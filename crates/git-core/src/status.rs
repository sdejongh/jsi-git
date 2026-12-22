//! State of the worktree and the index.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, Result},
    parse::{Fields, split_once},
    path::RepoPath,
    runner::Git,
    text,
};

/// How a file differs between two states.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ChangeKind {
    Added,
    Modified,
    Deleted,
    Renamed,
    Copied,
    /// Between a regular file, a symbolic link and a submodule.
    TypeChanged,
    Unmerged,
}

impl ChangeKind {
    /// Reads the letter used by `status` and `diff --raw`. `None` for "unchanged".
    pub(crate) fn from_letter(letter: u8) -> Result<Option<Self>> {
        Ok(Some(match letter {
            b'A' => Self::Added,
            b'M' => Self::Modified,
            b'D' => Self::Deleted,
            b'R' => Self::Renamed,
            b'C' => Self::Copied,
            b'T' => Self::TypeChanged,
            b'U' => Self::Unmerged,
            b'.' => return Ok(None),
            other => return Err(GitError::parse("a change", other.escape_ascii())),
        }))
    }
}

/// Why a file is in conflict: what each side did to it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ConflictKind {
    BothModified,
    BothAdded,
    /// Both sides renamed the file differently.
    BothDeleted,
    AddedByUs,
    AddedByThem,
    /// Deleted by us, modified by them.
    DeletedByUs,
    /// Modified by us, deleted by them.
    DeletedByThem,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum FileKind {
    Tracked,
    Untracked,
    Ignored,
    Conflicted,
}

/// What changed in a submodule.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SubmoduleChange {
    /// Another commit is checked out than the recorded one.
    pub commit_changed: bool,
    pub has_modified_files: bool,
    pub has_untracked_files: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FileStatus {
    /// Ends with `/` when it stands for a whole untracked or ignored directory.
    pub path: RepoPath,
    /// The previous path of a renamed file, or the source of a copy.
    pub original_path: Option<RepoPath>,
    pub kind: FileKind,
    /// What is staged. Always `None` for untracked and conflicted files.
    pub staged: Option<ChangeKind>,
    /// What is not staged. Always `None` for untracked and conflicted files.
    pub unstaged: Option<ChangeKind>,
    pub conflict: Option<ConflictKind>,
    pub submodule: Option<SubmoduleChange>,
}

/// The current branch compared with its upstream.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BranchStatus {
    /// `None` when HEAD is detached.
    pub name: Option<String>,
    /// `None` when there is no commit yet.
    pub oid: Option<String>,
    /// Short name, such as `origin/main`.
    pub upstream: Option<String>,
    /// Whether an upstream is configured but does not exist, usually because it was deleted.
    pub upstream_gone: bool,
    pub ahead: u32,
    pub behind: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Status {
    pub branch: BranchStatus,
    pub stash_count: u32,
    /// In the order of git: tracked files by path, then conflicted, untracked and ignored ones.
    pub files: Vec<FileStatus>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum UntrackedFiles {
    /// Every file.
    #[default]
    All,
    /// A new directory counts as one entry. Faster in large worktrees.
    Directories,
    None,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct StatusOptions {
    #[ts(as = "Option<_>", optional)]
    pub untracked: UntrackedFiles,
    /// Lists ignored files and directories too.
    #[ts(as = "Option<_>", optional)]
    pub ignored: bool,
}

pub async fn status(git: &Git, options: &StatusOptions) -> Result<Status> {
    let output = git
        .read("status")
        .args([
            "--porcelain=v2",
            "-z",
            "--branch",
            "--show-stash",
            "--ahead-behind",
            "--find-renames",
        ])
        .arg(match options.untracked {
            UntrackedFiles::All => "--untracked-files=all",
            UntrackedFiles::Directories => "--untracked-files=normal",
            UntrackedFiles::None => "--untracked-files=no",
        })
        .arg(if options.ignored {
            "--ignored=matching"
        } else {
            "--ignored=no"
        })
        .run()
        .await?;
    parse(output.nul_fields())
}

fn parse<'a>(records: impl Iterator<Item = &'a [u8]>) -> Result<Status> {
    let mut status = Status::default();
    let mut has_counts = false;
    let mut records = Fields::new("the status", records);
    while let Some(record) = records.maybe_next() {
        let unexpected = || GitError::parse("the status", record.escape_ascii());
        let (marker, rest) = split_once(record, b' ').ok_or_else(unexpected)?;
        match marker {
            b"#" => {
                let (name, value) = split_once(rest, b' ').ok_or_else(unexpected)?;
                has_counts |= name == b"branch.ab";
                read_header(&mut status, name, value).ok_or_else(unexpected)?;
            }
            b"1" => {
                // <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
                let mut fields = Fields::new("the status", rest.splitn(8, |byte| *byte == b' '));
                let file = tracked(fields.next()?, fields.next()?)?;
                let path = RepoPath::from_git(fields.nth_after(5)?);
                status.files.push(FileStatus { path, ..file });
            }
            b"2" => {
                // <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>, then the original path
                let mut fields = Fields::new("the status", rest.splitn(9, |byte| *byte == b' '));
                let file = tracked(fields.next()?, fields.next()?)?;
                let path = RepoPath::from_git(fields.nth_after(6)?);
                status.files.push(FileStatus {
                    path,
                    original_path: Some(RepoPath::from_git(records.next()?)),
                    ..file
                });
            }
            b"u" => {
                // <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
                let mut fields = Fields::new("the status", rest.splitn(10, |byte| *byte == b' '));
                let conflict = match fields.next()? {
                    b"UU" => ConflictKind::BothModified,
                    b"AA" => ConflictKind::BothAdded,
                    b"DD" => ConflictKind::BothDeleted,
                    b"AU" => ConflictKind::AddedByUs,
                    b"UA" => ConflictKind::AddedByThem,
                    b"DU" => ConflictKind::DeletedByUs,
                    b"UD" => ConflictKind::DeletedByThem,
                    _ => return Err(unexpected()),
                };
                let submodule = submodule(fields.next()?)?;
                status.files.push(FileStatus {
                    conflict: Some(conflict),
                    submodule,
                    ..file(FileKind::Conflicted, fields.nth_after(7)?)
                });
            }
            b"?" => status.files.push(file(FileKind::Untracked, rest)),
            b"!" => status.files.push(file(FileKind::Ignored, rest)),
            _ => return Err(unexpected()),
        }
    }
    status.branch.upstream_gone =
        status.branch.upstream.is_some() && status.branch.oid.is_some() && !has_counts;
    Ok(status)
}

/// Returns `None` if a known header is malformed. Unknown ones are ignored, as git asks.
fn read_header(status: &mut Status, name: &[u8], value: &[u8]) -> Option<()> {
    let branch = &mut status.branch;
    match name {
        b"branch.oid" if value != b"(initial)" => branch.oid = Some(text::lossy(value)),
        b"branch.head" if value != b"(detached)" => branch.name = Some(text::escape(value)),
        b"branch.upstream" => branch.upstream = Some(text::escape(value)),
        b"branch.ab" => {
            let (ahead, behind) = std::str::from_utf8(value).ok()?.split_once(' ')?;
            branch.ahead = ahead.strip_prefix('+')?.parse().ok()?;
            branch.behind = behind.strip_prefix('-')?.parse().ok()?;
        }
        b"stash" => status.stash_count = std::str::from_utf8(value).ok()?.parse().ok()?,
        _ => {}
    }
    Some(())
}

fn file(kind: FileKind, path: &[u8]) -> FileStatus {
    FileStatus {
        path: RepoPath::from_git(path),
        original_path: None,
        kind,
        staged: None,
        unstaged: None,
        conflict: None,
        submodule: None,
    }
}

/// A tracked file whose path is still to be filled in.
fn tracked(changes: &[u8], submodule_state: &[u8]) -> Result<FileStatus> {
    let [staged, unstaged] = changes else {
        return Err(GitError::parse("the status", changes.escape_ascii()));
    };
    Ok(FileStatus {
        staged: ChangeKind::from_letter(*staged)?,
        unstaged: ChangeKind::from_letter(*unstaged)?,
        submodule: submodule(submodule_state)?,
        ..file(FileKind::Tracked, b"")
    })
}

fn submodule(state: &[u8]) -> Result<Option<SubmoduleChange>> {
    match state {
        [b'N', ..] => Ok(None),
        [b'S', commit, modified, untracked] => Ok(Some(SubmoduleChange {
            commit_changed: *commit == b'C',
            has_modified_files: *modified == b'M',
            has_untracked_files: *untracked == b'U',
        })),
        _ => Err(GitError::parse("a submodule", state.escape_ascii())),
    }
}
