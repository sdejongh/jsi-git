//! Differences between two states of the repository.
//!
//! [`files`] lists what changed and [`file()`] reads one file, on demand. To act on some lines of
//! what [`file()`] returned, see [`crate::stage`].

pub(crate) mod patch;
mod sides;
pub(crate) use sides::worktree_file;
mod tool;
mod words;

use std::{
    collections::HashMap,
    ffi::OsString,
    hash::{DefaultHasher, Hash, Hasher},
};

use serde::{Deserialize, Serialize};
use tempfile::TempDir;
use ts_rs::TS;

use crate::{
    error::{GitError, GitErrorKind, Result},
    parse::Fields,
    path::RepoPath,
    runner::{Cmd, Git},
    status::ChangeKind,
    text,
    validate::Revision,
};
use patch::FilePatch;
pub use sides::{DiffSides, SidesOptions, sides};
pub use tool::{DiffToolName, configured_tool, external};

/// What is compared.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum DiffTarget {
    /// The index with the worktree: what can be staged. For a conflicted file, both sides of the
    /// merge with the worktree. [`files`] does not list untracked files, but [`file()`] reads them.
    Unstaged,
    /// HEAD with the index: what would be committed.
    Staged,
    /// A revision with the worktree.
    Worktree { revision: Revision },
    /// A commit with one of its parents.
    Commit {
        revision: Revision,
        /// From 1, for merges. The first if not given.
        #[serde(default)]
        #[ts(optional)]
        parent: Option<u32>,
    },
    /// Two revisions.
    Revisions {
        from: Revision,
        to: Revision,
        /// Starts from the merge base of both, as pull requests do.
        #[serde(default)]
        #[ts(as = "Option<_>", optional)]
        since_merge_base: bool,
    },
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum WhitespaceMode {
    #[default]
    Show,
    IgnoreAtLineEnd,
    /// Ignores a different amount of spaces.
    IgnoreAmount,
    IgnoreAll,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum DiffAlgorithm {
    Myers,
    Minimal,
    Patience,
    Histogram,
}

impl DiffAlgorithm {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Myers => "myers",
            Self::Minimal => "minimal",
            Self::Patience => "patience",
            Self::Histogram => "histogram",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct DiffOptions {
    /// 3 by default.
    #[ts(as = "Option<_>", optional)]
    pub context_lines: u32,
    #[ts(as = "Option<_>", optional)]
    pub whitespace: WhitespaceMode,
    /// The configured one if not given.
    pub algorithm: Option<DiffAlgorithm>,
    /// Beyond this, [`file()`] returns [`DiffContent::TooLarge`]. 2 MiB by default.
    #[ts(as = "Option<_>", optional)]
    pub max_bytes: u32,
    /// Whether to compute [`DiffLine::changed`]. True by default.
    #[ts(as = "Option<_>", optional)]
    pub words: bool,
}

impl Default for DiffOptions {
    fn default() -> Self {
        Self {
            context_lines: 3,
            whitespace: WhitespaceMode::Show,
            algorithm: None,
            max_bytes: 2 * 1024 * 1024,
            words: true,
        }
    }
}

/// One changed file, without its content.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FileChange {
    pub path: RepoPath,
    /// The previous path of a renamed file, or the source of a copy.
    pub original_path: Option<RepoPath>,
    pub change: ChangeKind,
    /// Such as `100644`. `None` where the file does not exist.
    pub old_mode: Option<String>,
    pub new_mode: Option<String>,
    /// `None` where the file does not exist, and for the content of the worktree.
    pub old_oid: Option<String>,
    pub new_oid: Option<String>,
    /// Numbers of lines. `None` for a binary file.
    pub additions: Option<u32>,
    pub deletions: Option<u32>,
    pub is_submodule: bool,
}

/// One changed file, with its content.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FileDiff {
    pub path: RepoPath,
    pub original_path: Option<RepoPath>,
    pub change: ChangeKind,
    pub old_mode: Option<String>,
    pub new_mode: Option<String>,
    /// Ids of the contents, for instance to display images. That of a file of the worktree is not
    /// in the repository until it is staged.
    pub old_oid: Option<String>,
    pub new_oid: Option<String>,
    pub content: DiffContent,
    /// Identifies this exact difference. [`crate::stage`] refuses to act if it is not current.
    pub fingerprint: String,
    /// Whether some hunks or lines can be staged, unstaged or discarded separately.
    pub can_select_lines: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum DiffContent {
    Text {
        hunks: Vec<DiffHunk>,
    },
    /// A conflicted file, compared with each side.
    Combined {
        hunks: Vec<CombinedHunk>,
    },
    Binary,
    Submodule {
        old_commit: Option<String>,
        new_commit: Option<String>,
        /// Whether the worktree of the submodule has changes that are not committed.
        is_dirty: bool,
    },
    /// Larger than [`DiffOptions::max_bytes`].
    TooLarge,
    /// Only the name or the mode changed, or the file is empty.
    Unchanged,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DiffHunk {
    /// Line numbers start from 1. When the count is 0, the start is the line before.
    pub old_start: u32,
    pub old_count: u32,
    pub new_start: u32,
    pub new_count: u32,
    /// The function or section the hunk is in, as guessed by git.
    pub heading: String,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum LineKind {
    Context,
    Added,
    Deleted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum LineEnding {
    Lf,
    CrLf,
    /// The last line of a file that does not end with a line break.
    None,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DiffLine {
    pub kind: LineKind,
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
    /// Without the line ending. Bytes that are not valid UTF-8 are replaced.
    pub text: String,
    pub ending: LineEnding,
    /// The parts to emphasise in a modified line. Empty if the line changed entirely.
    pub changed: Vec<TextRange>,
}

/// Part of a line, in UTF-16 units like the indices of JavaScript strings.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TextRange {
    pub start: u32,
    pub end: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CombinedHunk {
    pub new_start: u32,
    pub new_count: u32,
    pub heading: String,
    pub lines: Vec<CombinedLine>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CombinedLine {
    /// Compared with each side: ours first, then theirs.
    pub sides: Vec<LineKind>,
    /// `None` if the line is not in the result.
    pub new_line: Option<u32>,
    pub text: String,
    pub ending: LineEnding,
}

/// Lists the changed files, by path.
pub async fn files(
    git: &Git,
    target: &DiffTarget,
    options: &DiffOptions,
) -> Result<Vec<FileChange>> {
    let (git, _index) = comparing(git, target).await?;
    let output = command(&git, target, options)
        .args(["--raw", "--numstat", "-z", "--no-abbrev"])
        .paths([])
        .run()
        .await?;
    parse_files(output.nul_fields())
}

fn parse_files<'a>(fields: impl Iterator<Item = &'a [u8]>) -> Result<Vec<FileChange>> {
    let mut fields = Fields::new("the changed files", fields);
    let mut files: Vec<FileChange> = Vec::new();
    let mut index: HashMap<RepoPath, usize> = HashMap::new();
    while let Some(field) = fields.maybe_next() {
        let unexpected = || GitError::parse("the changed files", field.escape_ascii());
        let line = std::str::from_utf8(field).unwrap_or_default();
        if line.starts_with(':') {
            // `:<old mode> <new mode> <old id> <new id> <change>[<score>]`, then the paths. For a
            // conflicted file, one more colon, mode and id per additional parent.
            let parents = line.bytes().take_while(|byte| *byte == b':').count();
            let words: Vec<&str> = line[parents..].split(' ').collect();
            let [old_mode, .., change] = words[..] else {
                return Err(unexpected());
            };
            let (Some(new_mode), Some(old_oid), Some(new_oid)) = (
                words.get(parents),
                words.get(parents + 1),
                words.get(2 * parents + 1),
            ) else {
                return Err(unexpected());
            };
            let change = if parents > 1 {
                ChangeKind::Unmerged
            } else {
                let letter = *change.as_bytes().first().ok_or_else(unexpected)?;
                ChangeKind::from_letter(letter)?.ok_or_else(unexpected)?
            };
            let has_two_paths = matches!(change, ChangeKind::Renamed | ChangeKind::Copied);
            let original_path = if has_two_paths {
                Some(RepoPath::from_git(fields.next()?))
            } else {
                None
            };
            let path = RepoPath::from_git(fields.next()?);
            // A conflicted file is listed again with its differences with our side.
            if let Some(existing) = index.get(&path) {
                if change == ChangeKind::Unmerged {
                    files[*existing].change = change;
                }
                continue;
            }
            index.insert(path.clone(), files.len());
            files.push(FileChange {
                path,
                original_path,
                change,
                old_mode: existing(old_mode),
                new_mode: existing(new_mode),
                old_oid: existing(old_oid),
                new_oid: existing(new_oid),
                additions: Some(0),
                deletions: Some(0),
                is_submodule: [old_mode, new_mode].contains(&SUBMODULE),
            });
        } else {
            // `<additions>\t<deletions>\t<path>`, or an empty path followed by the old and the new.
            let mut parts = field.splitn(3, |byte| *byte == b'\t');
            let (Some(additions), Some(deletions), Some(path)) =
                (parts.next(), parts.next(), parts.next())
            else {
                return Err(unexpected());
            };
            let path = if path.is_empty() {
                fields.next()?;
                fields.next()?
            } else {
                path
            };
            // `-` for binary files.
            let number = |field: &[u8]| text::lossy(field).parse::<u32>().ok();
            if let Some(file) = index.get(&RepoPath::from_git(path)) {
                files[*file].additions = number(additions);
                files[*file].deletions = number(deletions);
            }
        }
    }
    Ok(files)
}

const SUBMODULE: &str = "160000";
const SYMLINK: &str = "120000";

fn existing(value: &str) -> Option<String> {
    value
        .bytes()
        .any(|byte| byte != b'0')
        .then(|| value.to_owned())
}

/// Reads the changes of one file. `original_path` is that of [`FileChange`] or
/// [`FileStatus`](crate::status::FileStatus). Returns `None` if the file has no difference (any
/// more).
pub async fn file(
    git: &Git,
    target: &DiffTarget,
    path: &RepoPath,
    original_path: Option<&RepoPath>,
    options: &DiffOptions,
) -> Result<Option<FileDiff>> {
    let raw = RawDiff::read(git, target, path, original_path, options).await?;
    let mut diff = FileDiff {
        path: path.clone(),
        original_path: None,
        change: ChangeKind::Modified,
        old_mode: None,
        new_mode: None,
        old_oid: None,
        new_oid: None,
        content: DiffContent::TooLarge,
        fingerprint: raw.fingerprint(),
        can_select_lines: false,
    };
    if raw.is_truncated {
        return Ok(Some(diff));
    }
    let patches = raw.patches(path)?;
    let (Some(first), Some(last)) = (patches.first(), patches.last()) else {
        return Ok(None);
    };

    diff.change = change_kind(&patches);
    if first.is_rename || first.is_copy {
        diff.original_path = first.old_path.clone();
    }
    // Git writes the change of type of a file as a deletion then a creation.
    diff.old_mode = first.old_mode.map(str::to_owned);
    diff.new_mode = last.new_mode.map(str::to_owned);
    diff.old_oid = first.old_oid.map(str::to_owned);
    diff.new_oid = last.new_oid.map(str::to_owned);
    diff.can_select_lines =
        options.whitespace == WhitespaceMode::Show && can_select_lines(&patches);
    diff.content = content(&patches, options.words);
    Ok(Some(diff))
}

fn change_kind(patches: &[FilePatch<'_>]) -> ChangeKind {
    match patches {
        [_, _, ..] => ChangeKind::TypeChanged,
        [patch] if patch.parent_count > 1 => ChangeKind::Unmerged,
        [patch] if patch.is_rename => ChangeKind::Renamed,
        [patch] if patch.is_copy => ChangeKind::Copied,
        [patch] if patch.old_path.is_none() => ChangeKind::Added,
        [patch] if patch.new_path.is_none() => ChangeKind::Deleted,
        _ => ChangeKind::Modified,
    }
}

pub(crate) fn can_select_lines(patches: &[FilePatch<'_>]) -> bool {
    let [patch] = patches else { return false };
    let is_special = |mode: Option<&str>| matches!(mode, Some(SUBMODULE | SYMLINK));
    patch.parent_count == 1
        && !patch.hunks.is_empty()
        && !is_special(patch.old_mode)
        && !is_special(patch.new_mode)
}

fn content(patches: &[FilePatch<'_>], words: bool) -> DiffContent {
    let hunks = || patches.iter().flat_map(|patch| &patch.hunks);
    if patches.iter().any(|patch| patch.is_binary) {
        return DiffContent::Binary;
    }
    if let [patch] = patches
        && [patch.old_mode, patch.new_mode].contains(&Some(SUBMODULE))
        && patch.parent_count == 1
    {
        let commit = |mark: &[u8]| {
            hunks()
                .flat_map(|hunk| &hunk.lines)
                .find(|line| line.marks == mark)
                .and_then(|line| line.content.strip_prefix(b"Subproject commit "))
                .map(text::lossy)
        };
        let new_commit = commit(b"+");
        let is_dirty = new_commit
            .as_ref()
            .is_some_and(|new| new.ends_with("-dirty"));
        return DiffContent::Submodule {
            old_commit: commit(b"-"),
            new_commit: new_commit.map(|new| new.trim_end_matches("-dirty").to_owned()),
            is_dirty,
        };
    }
    if hunks().next().is_none() {
        return DiffContent::Unchanged;
    }
    if patches[0].parent_count > 1 {
        return DiffContent::Combined {
            hunks: hunks().map(combined_hunk).collect(),
        };
    }
    DiffContent::Text {
        hunks: hunks().map(|hunk| text_hunk(hunk, words)).collect(),
    }
}

pub(crate) fn text_hunk(hunk: &patch::Hunk<'_>, words: bool) -> DiffHunk {
    let old = hunk.old[0];
    let mut old_line = old.start;
    let mut new_line = hunk.new.start;
    let take = |line: &mut u32| {
        *line += 1;
        Some(*line - 1)
    };
    let mut lines: Vec<DiffLine> = hunk
        .lines
        .iter()
        .map(|line| {
            let kind = line_kind(line.marks[0]);
            let (text, ending) = split_ending(line);
            DiffLine {
                kind,
                old_line: if kind == LineKind::Added {
                    None
                } else {
                    take(&mut old_line)
                },
                new_line: if kind == LineKind::Deleted {
                    None
                } else {
                    take(&mut new_line)
                },
                text,
                ending,
                changed: Vec::new(),
            }
        })
        .collect();
    if words {
        mark_words(&mut lines);
    }
    DiffHunk {
        old_start: old.start,
        old_count: old.count,
        new_start: hunk.new.start,
        new_count: hunk.new.count,
        heading: text::lossy(hunk.heading),
        lines,
    }
}

/// Compares each run of deleted lines with the added lines that follow.
fn mark_words(lines: &mut [DiffLine]) {
    let run = |lines: &[DiffLine], from: usize, kind: LineKind| {
        from + lines[from..]
            .iter()
            .take_while(|line| line.kind == kind)
            .count()
    };
    let mut start = 0;
    while start < lines.len() {
        let middle = run(lines, start, LineKind::Deleted);
        let end = run(lines, middle, LineKind::Added);
        if middle > start && end > middle {
            let texts: Vec<&str> = lines[start..end]
                .iter()
                .map(|line| line.text.as_str())
                .collect();
            let (removed, added) = texts.split_at(middle - start);
            let (removed, added) = words::changed_ranges(removed, added);
            for (line, changed) in lines[start..end]
                .iter_mut()
                .zip(removed.into_iter().chain(added))
            {
                line.changed = changed;
            }
        }
        start = end.max(start + 1);
    }
}

fn combined_hunk(hunk: &patch::Hunk<'_>) -> CombinedHunk {
    let mut new_line = hunk.new.start;
    CombinedHunk {
        new_start: hunk.new.start,
        new_count: hunk.new.count,
        heading: text::lossy(hunk.heading),
        lines: hunk
            .lines
            .iter()
            .map(|line| {
                let (text, ending) = split_ending(line);
                let is_in_result = !line.marks.contains(&b'-');
                let number = new_line;
                new_line += u32::from(is_in_result);
                CombinedLine {
                    sides: line.marks.iter().map(|mark| line_kind(*mark)).collect(),
                    new_line: is_in_result.then_some(number),
                    text,
                    ending,
                }
            })
            .collect(),
    }
}

fn line_kind(mark: u8) -> LineKind {
    match mark {
        b'+' => LineKind::Added,
        b'-' => LineKind::Deleted,
        _ => LineKind::Context,
    }
}

fn split_ending(line: &patch::Line<'_>) -> (String, LineEnding) {
    match line.content.strip_suffix(b"\r") {
        _ if !line.has_newline => (text::lossy(line.content), LineEnding::None),
        Some(content) => (text::lossy(content), LineEnding::CrLf),
        None => (text::lossy(line.content), LineEnding::Lf),
    }
}

/// The patch of one file, as printed by git.
pub(crate) struct RawDiff {
    bytes: Vec<u8>,
    pub is_truncated: bool,
}

impl RawDiff {
    pub async fn read(
        git: &Git,
        target: &DiffTarget,
        path: &RepoPath,
        original_path: Option<&RepoPath>,
        options: &DiffOptions,
    ) -> Result<Self> {
        let max_bytes = options.max_bytes as usize;
        // Without the original path, git would see a new file rather than a rename.
        let (compared, _index) = comparing(git, target).await?;
        let mut output = command(&compared, target, options)
            .args(patch_options(options))
            .paths(original_path.into_iter().chain([path]))
            .max_stdout(max_bytes)
            .run()
            .await?;
        if output.stdout.is_empty()
            && *target == DiffTarget::Unstaged
            && is_untracked(git, path).await?
        {
            if path.as_bytes().ends_with(b"/") {
                return Err(GitError::new(
                    GitErrorKind::Unsupported,
                    format!("'{}' is a directory", path.display()),
                ));
            }
            // `./` keeps a file named `-` from meaning the standard input.
            let mut file = OsString::from("./");
            file.push(path.to_os_string()?);
            output = diff_options(git.read("diff"), options)
                .args(["--patch", "--full-index", "--no-index", "--", "/dev/null"])
                .arg(file)
                .ok_codes(&[0, 1]) // 1: the files differ
                .max_stdout(max_bytes)
                .run()
                .await?;
        }
        Ok(Self {
            bytes: output.stdout,
            is_truncated: output.truncated,
        })
    }

    pub fn fingerprint(&self) -> String {
        let mut hasher = DefaultHasher::new();
        self.bytes.hash(&mut hasher);
        format!("{:016x}", hasher.finish())
    }

    /// The parts about `path`: usually one, two if its type changed.
    pub fn patches(&self, path: &RepoPath) -> Result<Vec<FilePatch<'_>>> {
        let mut patches = patch::parse(&self.bytes)?;
        // If `path` is also a directory in one of the two states, git included its files. For an
        // untracked file, the name in the patch has a `./` prefix.
        patches.retain(|patch| {
            let name = patch.new_path.as_ref().or(patch.old_path.as_ref());
            name.is_some_and(|name| {
                let name = name.as_bytes();
                name.strip_prefix(b"./").unwrap_or(name) == path.as_bytes()
            })
        });
        Ok(patches)
    }
}

/// Whether the file exists and is not in the index, even if it is ignored.
async fn is_untracked(git: &Git, path: &RepoPath) -> Result<bool> {
    let output = git
        .read("ls-files")
        .args(["-z", "--others"])
        .paths([path])
        .run()
        .await?;
    Ok(output.nul_fields().any(|found| found == path.as_bytes()))
}

/// The handle to compare `target` with. Where the worktree is involved, `git diff` saves the index
/// it refreshed: it gets a copy, which lives as long as the returned directory.
async fn comparing(git: &Git, target: &DiffTarget) -> Result<(Git, Option<TempDir>)> {
    Ok(match target {
        DiffTarget::Unstaged | DiffTarget::Worktree { .. } => {
            let (git, directory) = git.with_index_copy().await?;
            (git, Some(directory))
        }
        _ => (git.clone(), None),
    })
}

/// The command comparing `target`, without what to print nor the paths.
fn command(git: &Git, target: &DiffTarget, options: &DiffOptions) -> Cmd {
    let diff = || diff_options(git.read("diff"), options).arg("--find-renames");
    match target {
        DiffTarget::Unstaged => diff(),
        DiffTarget::Staged => diff().arg("--cached"),
        DiffTarget::Worktree { revision } => diff().rev(revision.peeled()),
        DiffTarget::Commit {
            revision,
            parent: Some(parent),
        } => diff().revs([format!("{}^{parent}", revision.peeled()), revision.peeled()]),
        // Unlike `diff`, this also accepts the first commit, which has no parent.
        DiffTarget::Commit {
            revision,
            parent: None,
        } => diff_options(git.read("diff-tree"), options)
            .args([
                "--root",
                "--no-commit-id",
                "-r",
                "--diff-merges=first-parent",
                "--find-renames",
            ])
            .rev(revision.peeled()),
        DiffTarget::Revisions {
            from,
            to,
            since_merge_base,
        } => {
            let cmd = diff().arg_if(*since_merge_base, "--merge-base");
            cmd.revs([from.peeled(), to.peeled()])
        }
    }
}

/// Separate from [`diff_options`] because `--unified` implies `--patch`.
fn patch_options(options: &DiffOptions) -> [String; 4] {
    [
        "--patch".to_owned(),
        "--full-index".to_owned(),
        "--inter-hunk-context=0".to_owned(),
        format!("--unified={}", options.context_lines),
    ]
}

/// Options that make the output independent from the user's configuration.
fn diff_options(cmd: Cmd, options: &DiffOptions) -> Cmd {
    cmd.args([
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--no-relative",
        "--submodule=short",
        "--src-prefix=a/",
        "--dst-prefix=b/",
    ])
    .args(match options.whitespace {
        WhitespaceMode::Show => None,
        WhitespaceMode::IgnoreAtLineEnd => Some("--ignore-space-at-eol"),
        WhitespaceMode::IgnoreAmount => Some("--ignore-space-change"),
        WhitespaceMode::IgnoreAll => Some("--ignore-all-space"),
    })
    .opt(
        "--diff-algorithm=",
        options.algorithm.map(DiffAlgorithm::as_str),
    )
}
