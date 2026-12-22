//! Staging, unstaging and discarding: whole files, hunks, or single lines.
//!
//! Lines are handled by building a patch with only the selected changes and giving it to
//! `git apply`, which takes care of filters and line endings.
//!
//! **Destructive**: functions named `discard_*` lose work. The caller takes a restore point first.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    diff::{
        DiffOptions, DiffTarget, RawDiff, WhitespaceMode, can_select_lines,
        patch::{self, FilePatch, Hunk},
    },
    error::{GitError, GitErrorKind, Result},
    path::{RepoPath, argument_batches},
    runner::Git,
};

/// Stages the current state of files, including their deletion.
pub async fn stage_paths(git: &Git, paths: &[RepoPath]) -> Result<()> {
    if paths.is_empty() {
        return Ok(());
    }
    git.write("add")
        .arg("--all")
        .paths_from_stdin(paths)
        .run()
        .await?;
    Ok(())
}

pub async fn stage_all(git: &Git) -> Result<()> {
    git.write("add").arg("--all").run().await?;
    Ok(())
}

/// Puts files back in the index as they are in HEAD. The worktree does not change. A conflicted
/// file is no longer marked as such, and keeps its conflict markers.
pub async fn unstage_paths(git: &Git, paths: &[RepoPath]) -> Result<()> {
    if paths.is_empty() {
        return Ok(());
    }
    // Unlike `restore --staged`, this works before the first commit.
    git.write("reset")
        .arg("--quiet")
        .paths_from_stdin(paths)
        .run()
        .await?;
    Ok(())
}

pub async fn unstage_all(git: &Git) -> Result<()> {
    git.write("reset").arg("--quiet").run().await?;
    Ok(())
}

/// Puts files back in the worktree as they are in the index, and deletes those that are not in it:
/// only what is staged remains. **Destructive.**
pub async fn discard_paths(git: &Git, paths: &[RepoPath]) -> Result<()> {
    for batch in argument_batches(paths) {
        // The index holds nothing of the files added with `--intent-to-add`: restoring them would
        // empty them. Make them untracked first.
        let output = git
            .read("diff")
            .args([
                "--name-only",
                "--diff-filter=A",
                "--no-renames",
                "--no-relative",
                "-z",
            ])
            .paths(batch)
            .run()
            .await?;
        let intended: Vec<RepoPath> = output.nul_fields().map(RepoPath::from_git).collect();
        unstage_paths(git, &intended).await?;

        let output = git
            .read("ls-files")
            .args(["-z", "--cached", "--deduplicate"])
            .paths(batch)
            .run()
            .await?;
        let tracked: HashSet<&[u8]> = output.nul_fields().collect();
        let (tracked, untracked): (Vec<_>, Vec<_>) = batch
            .iter()
            .partition(|path| tracked.contains(path.as_bytes()));
        if !tracked.is_empty() {
            git.write("restore")
                .arg("--worktree")
                .paths_from_stdin(tracked)
                .run()
                .await?;
        }
        if !untracked.is_empty() {
            git.write("clean")
                .args(["--force", "-d", "--quiet"])
                .paths(untracked)
                .run()
                .await?;
        }
    }
    Ok(())
}

/// Puts files back in the index and the worktree as they are in HEAD, and deletes those that are
/// not in it. **Destructive.**
pub async fn discard_paths_to_head(git: &Git, paths: &[RepoPath]) -> Result<()> {
    unstage_paths(git, paths).await?;
    discard_paths(git, paths).await
}

/// Lines selected in a hunk of a [`FileDiff`](crate::diff::FileDiff).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct HunkSelection {
    /// Index in [`DiffContent::Text`](crate::diff::DiffContent::Text).
    pub hunk: u32,
    /// Indices in [`DiffHunk::lines`](crate::diff::DiffHunk::lines). Context lines are ignored.
    /// The whole hunk if not given.
    #[serde(default)]
    #[ts(optional)]
    pub lines: Option<Vec<u32>>,
}

/// Part of the changes of a file, as displayed from [`crate::diff::file`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PartialChange {
    pub path: RepoPath,
    #[serde(default)]
    #[ts(optional)]
    pub original_path: Option<RepoPath>,
    /// The options the difference was read with.
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub options: DiffOptions,
    /// That of the displayed [`FileDiff`](crate::diff::FileDiff). If the file changed since, the
    /// functions fail with [`GitErrorKind::StaleDiff`] and do nothing.
    pub fingerprint: String,
    pub hunks: Vec<HunkSelection>,
}

/// Stages some lines of the [`DiffTarget::Unstaged`] difference.
pub async fn stage_lines(git: &Git, change: &PartialChange) -> Result<()> {
    apply(git, change, Action::Stage).await
}

/// Unstages some lines of the [`DiffTarget::Staged`] difference.
pub async fn unstage_lines(git: &Git, change: &PartialChange) -> Result<()> {
    apply(git, change, Action::Unstage).await
}

/// Removes some lines of the [`DiffTarget::Unstaged`] difference from the worktree.
/// **Destructive.**
pub async fn discard_lines(git: &Git, change: &PartialChange) -> Result<()> {
    apply(git, change, Action::Discard).await
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Action {
    Stage,
    Unstage,
    Discard,
}

async fn apply(git: &Git, change: &PartialChange, action: Action) -> Result<()> {
    let target = match action {
        Action::Stage | Action::Discard => DiffTarget::Unstaged,
        Action::Unstage => DiffTarget::Staged,
    };
    let selected = SelectedLines::read(git, &target, change, action != Action::Stage).await?;
    if action != Action::Unstage && selected.is_rename {
        return Err(unsupported(change, "it was renamed"));
    }
    if selected.is_everything && selected.creates_or_deletes {
        // The file itself appears or disappears, rather than its lines.
        let paths = std::slice::from_ref(&change.path);
        return match action {
            Action::Stage => stage_paths(git, paths).await,
            Action::Unstage => unstage_paths(git, paths).await,
            Action::Discard => discard_paths(git, paths).await,
        };
    }
    selected.apply(git, action != Action::Discard).await
}

fn unsupported(change: &PartialChange, why: &str) -> GitError {
    GitError::new(
        GitErrorKind::Unsupported,
        format!("cannot select lines of '{}': {why}", change.path.display()),
    )
}

/// A selection checked against the current difference, as a patch.
pub(crate) struct SelectedLines {
    /// Whether all the changed lines of the file are selected.
    pub is_everything: bool,
    /// Whether the file exists on one side only.
    pub creates_or_deletes: bool,
    pub is_rename: bool,
    patch: Vec<u8>,
    has_context: bool,
}

impl SelectedLines {
    /// The patch makes the selected changes of `target`, or undoes them if `reverse`.
    pub async fn read(
        git: &Git,
        target: &DiffTarget,
        change: &PartialChange,
        reverse: bool,
    ) -> Result<Self> {
        if change.options.whitespace != WhitespaceMode::Show {
            return Err(unsupported(change, "whitespace changes are hidden"));
        }
        let raw = RawDiff::read(
            git,
            target,
            &change.path,
            change.original_path.as_ref(),
            &change.options,
        )
        .await?;
        if raw.fingerprint() != change.fingerprint {
            return Err(GitError::new(
                GitErrorKind::StaleDiff,
                format!("'{}' changed since it was displayed", change.path.display()),
            ));
        }
        if raw.is_truncated {
            return Err(unsupported(change, "the difference is too large"));
        }
        let patches = raw.patches(&change.path)?;
        if !can_select_lines(&patches) {
            return Err(unsupported(change, "its content is not plain text"));
        }
        let file = &patches[0];
        let selection = Selection::new(file, &change.hunks)?;

        // Undoing a change is applying the opposite one, so from here there is only one direction:
        // from what is there now, to what will be.
        let (old, new) = (
            (file.old_path.is_some(), file.old_mode),
            (file.new_path.is_some(), file.new_mode),
        );
        let ((exists_before, _), (exists_after, mode)) =
            if reverse { (new, old) } else { (old, new) };
        let created_mode = if exists_before {
            None
        } else {
            Some(mode.unwrap_or("100644"))
        };
        Ok(Self {
            is_everything: selection.is_everything,
            creates_or_deletes: !(exists_before && exists_after),
            is_rename: file.is_rename,
            patch: build_patch(&change.path, file, &selection, reverse, created_mode),
            has_context: change.options.context_lines > 0,
        })
    }

    /// Applies the patch to the index, or to the worktree.
    pub async fn apply(self, git: &Git, to_index: bool) -> Result<()> {
        git.write("apply")
            .arg_if(to_index, "--cached")
            .args(["--whitespace=nowarn", "--no-ignore-whitespace"])
            .arg_if(!self.has_context, "--unidiff-zero")
            .arg("-")
            .stdin(self.patch)
            .run()
            .await?;
        Ok(())
    }
}

/// Selected lines, as (hunk, line) indices.
struct Selection {
    lines: HashSet<(usize, usize)>,
    is_everything: bool,
}

impl Selection {
    fn new(file: &FilePatch<'_>, hunks: &[HunkSelection]) -> Result<Self> {
        let is_change = |hunk: &Hunk<'_>, line: usize| hunk.lines[line].marks != b" ";
        let mut lines = HashSet::new();
        for selected in hunks {
            let index = selected.hunk as usize;
            let hunk = file
                .hunks
                .get(index)
                .ok_or_else(|| GitError::invalid(format!("there is no hunk {index}")))?;
            let all = 0..hunk.lines.len();
            let wanted: Vec<usize> = match &selected.lines {
                Some(lines) => lines.iter().map(|line| *line as usize).collect(),
                None => all.clone().collect(),
            };
            for line in wanted {
                if !all.contains(&line) {
                    return Err(GitError::invalid(format!(
                        "there is no line {line} in hunk {index}"
                    )));
                }
                if is_change(hunk, line) {
                    lines.insert((index, line));
                }
            }
        }
        if lines.is_empty() {
            return Err(GitError::invalid("no changed line is selected"));
        }
        let changes = file
            .hunks
            .iter()
            .map(|hunk| {
                (0..hunk.lines.len())
                    .filter(|line| is_change(hunk, *line))
                    .count()
            })
            .sum::<usize>();
        Ok(Self {
            is_everything: lines.len() == changes,
            lines,
        })
    }
}

/// Builds the patch that makes only the selected changes. `reverse` undoes them instead.
///
/// The patch must match exactly what is there before. So a change that is not selected disappears
/// if it would add a line, and becomes a context line if it would remove one.
fn build_patch(
    path: &RepoPath,
    file: &FilePatch<'_>,
    selection: &Selection,
    reverse: bool,
    created_mode: Option<&str>,
) -> Vec<u8> {
    let old_name = patch::quote("a/", path);
    let new_name = patch::quote("b/", path);
    let mut out = Vec::new();
    push_line(&mut out, &[b"diff --git ", &old_name, b" ", &new_name]);
    if let Some(mode) = created_mode {
        push_line(&mut out, &[b"new file mode ", mode.as_bytes()]);
        push_line(&mut out, &[b"--- /dev/null"]);
    } else {
        push_line(&mut out, &[b"--- ", &old_name]);
    }
    push_line(&mut out, &[b"+++ ", &new_name]);

    // Lines added minus removed by the previous hunks.
    let mut shift: i64 = 0;
    for (index, hunk) in file.hunks.iter().enumerate() {
        let mut lines: Vec<PatchLine<'_>> = hunk
            .lines
            .iter()
            .enumerate()
            .filter_map(|(line_index, line)| {
                let mark = match (line.marks[0], reverse) {
                    (b'+', true) => b'-',
                    (b'-', true) => b'+',
                    (mark, _) => mark,
                };
                let is_selected = selection.lines.contains(&(index, line_index));
                let mark = match mark {
                    b'+' if !is_selected => return None,
                    b'-' if !is_selected => b' ',
                    mark => mark,
                };
                Some(PatchLine {
                    mark,
                    content: line.content,
                    has_newline: line.has_newline,
                })
            })
            .collect();
        if lines.iter().all(|line| line.mark == b' ') {
            continue;
        }
        complete_last_lines(&mut lines);

        let count = |ignored: u8| lines.iter().filter(|line| line.mark != ignored).count() as i64;
        let (before_count, after_count) = (count(b'+'), count(b'-'));
        let range = if reverse { hunk.new } else { hunk.old[0] };
        // When a range is empty, the number is that of the line before it.
        let first = i64::from(range.start) + i64::from(range.count == 0);
        let before_start = if before_count == 0 { first - 1 } else { first };
        // Except here: `git apply` starts looking for the lines to remove at this number minus one.
        // Without context, it would find an identical line above first.
        let after_start = first + shift;
        let header = format!("@@ -{before_start},{before_count} +{after_start},{after_count} @@");
        shift += after_count - before_count;
        push_line(&mut out, &[header.as_bytes()]);
        for line in lines {
            push_line(&mut out, &[&[line.mark], line.content]);
            if !line.has_newline {
                push_line(&mut out, &[b"\\ No newline at end of file"]);
            }
        }
    }
    out
}

#[derive(Clone, Copy)]
struct PatchLine<'a> {
    mark: u8,
    content: &'a [u8],
    has_newline: bool,
}

/// Selecting some lines can leave a line without line break in the middle of the resulting file,
/// where it would merge with the next one. Such a line gets its line break.
fn complete_last_lines(lines: &mut Vec<PatchLine<'_>>) {
    let Some(last_after) = lines.iter().rposition(|line| line.mark != b'-') else {
        return;
    };
    let mut index = 0;
    let mut last_after = last_after;
    while index < last_after {
        let line = lines[index];
        if !line.has_newline && line.mark != b'-' {
            let completed = PatchLine {
                mark: b'+',
                has_newline: true,
                ..line
            };
            if line.mark == b' ' {
                // It exists without line break before: replace it.
                lines[index].mark = b'-';
                lines.insert(index + 1, completed);
                index += 1;
                last_after += 1;
            } else {
                lines[index] = completed;
            }
        }
        index += 1;
    }
}

fn push_line(out: &mut Vec<u8>, parts: &[&[u8]]) {
    for part in parts {
        out.extend_from_slice(part);
    }
    out.push(b'\n');
}
