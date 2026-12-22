//! Restore points: what makes destructive operations undoable.
//!
//! [`protect`] wraps a destructive operation. It records the state before it, runs it, and records
//! what it changed. [`undo`] later reverts exactly those changes and nothing else, so files, refs
//! and index entries that the operation did not touch keep whatever was done to them since. The
//! state found by an undo is recorded first, which makes the undo itself undoable (redo).
//!
//! # What is stored
//!
//! A restore point is a commit at `refs/jsi-git/undo/<id>`. There is no separate journal file that
//! could disagree with it. Its tree contains:
//!
//! | Path | Content |
//! |---|---|
//! | `entry.json` | [`UndoEntry`] |
//! | `state.json` | The state before the operation ([`capture::State`]) |
//! | `effects.json` | What the operation changed ([`effects::Effects`]); absent until it ended |
//! | `index` | The index file |
//! | `index-tree/`, `objects/` | The objects those refer to, so that git keeps them |
//!
//! Its parents are the commits the state refers to. Other objects, such as annotated tags, are kept
//! by `refs/jsi-git/keep/<id>/<n>`.
//!
//! Files are stored byte for byte, without the conversions git applies (line endings, LFS), since
//! those can lose information.
//!
//! # Rules
//!
//! - Callers run these functions while nothing else writes to the repository.
//! - When something cannot be saved and the operation could destroy it, the operation is refused.
//! - When something changed since the operation, [`undo`] changes nothing and says what it is. It
//!   goes on only if asked again with `force`; even then, what it overwrites is saved first.
//! - Ignored files are never written, overwritten or deleted.

mod capture;
mod effects;
mod restore;
mod store;

use std::time::Duration;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub use restore::{preview, undo};
pub use store::prune;

use crate::{
    error::{GitError, GitErrorKind, Result},
    path::RepoPath,
    runner::Git,
    validate::Revision,
};
use capture::Place;
use effects::Effects;

/// Restore points older than this are deleted.
pub const MAX_AGE: Duration = Duration::from_secs(30 * 24 * 3600);

/// Beyond this number, the oldest restore points of a worktree are deleted.
pub const MAX_ENTRIES: usize = 100;

/// Files bigger than this in total are not saved: see [`Uncovered`].
pub const DEFAULT_MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;

/// Identifies a restore point. Ids sort in the order of creation.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(try_from = "String", into = "String")]
#[ts(export, type = "string")]
pub struct UndoId(String);

impl UndoId {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl From<UndoId> for String {
    fn from(id: UndoId) -> Self {
        id.0
    }
}

impl TryFrom<String> for UndoId {
    type Error = GitError;
    fn try_from(id: String) -> Result<Self> {
        // It becomes part of a ref name.
        let valid =
            |byte: u8| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte) || byte == b'-';
        if id.is_empty() || id.len() > 64 || id.starts_with('-') || !id.bytes().all(valid) {
            return Err(GitError::invalid(format!("invalid restore point '{id}'")));
        }
        Ok(Self(id))
    }
}

/// What the operation could destroy, besides refs.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum AtRisk {
    /// Tracked files, as with `reset --hard`.
    #[default]
    Tracked,
    /// Tracked files, and the untracked ones that exist in this revision, as when checking it out
    /// by force.
    Checkout(Revision),
    /// Untracked files too, as with `clean`.
    Everything,
    /// Only these files.
    Paths(Vec<RepoPath>),
}

/// What to record before an operation.
#[derive(Debug, Clone)]
pub struct SnapshotRequest {
    /// Name of the operation, in camelCase, such as `branchDelete`. The UI translates it.
    pub operation: String,
    /// What it applies to, such as a branch name. Shown as is.
    pub detail: Option<String>,
    /// Refs that may change: full names, or prefixes ending with `/`. The current branch is always
    /// included. `refs/stash` stands for the whole list of stashes, and branches come with their
    /// configuration, as does a remote with `refs/remotes/<name>/`.
    pub refs: Vec<String>,
    /// Whether the index, the files and the operation in progress may change.
    pub worktree: bool,
    pub at_risk: AtRisk,
    /// Ignored files that the operation deletes, to save as well.
    pub ignored: Vec<RepoPath>,
    /// Largest total size of the files to save.
    pub max_bytes: u64,
}

impl SnapshotRequest {
    /// For an operation that only changes refs, such as deleting a branch.
    pub fn refs<R: Into<String>>(
        operation: impl Into<String>,
        refs: impl IntoIterator<Item = R>,
    ) -> Self {
        Self {
            operation: operation.into(),
            detail: None,
            refs: refs.into_iter().map(Into::into).collect(),
            worktree: false,
            at_risk: AtRisk::default(),
            ignored: Vec::new(),
            max_bytes: DEFAULT_MAX_BYTES,
        }
    }

    /// For an operation that changes the index or files, and may move the current branch.
    pub fn worktree(operation: impl Into<String>) -> Self {
        Self {
            worktree: true,
            ..Self::refs(operation, Vec::<String>::new())
        }
    }

    pub fn detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }

    pub fn with_refs<R: Into<String>>(mut self, refs: impl IntoIterator<Item = R>) -> Self {
        self.refs.extend(refs.into_iter().map(Into::into));
        self
    }

    pub fn at_risk(mut self, at_risk: AtRisk) -> Self {
        self.at_risk = at_risk;
        self
    }

    pub fn with_ignored(mut self, paths: impl IntoIterator<Item = RepoPath>) -> Self {
        self.ignored.extend(paths);
        self
    }
}

/// Something in the worktree that a restore point does not contain.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Uncovered {
    pub path: RepoPath,
    pub reason: UncoveredReason,
    pub is_tracked: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum UncoveredReason {
    /// Another repository, which is not a submodule.
    NestedRepository,
    /// A submodule with changes of its own.
    Submodule,
    TooLarge,
    Unreadable,
}

/// A restore point, as listed in the undo history.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UndoEntry {
    pub id: UndoId,
    /// Such as `reset`. `undo` for the state recorded by an undo.
    pub operation: String,
    pub detail: Option<String>,
    /// Milliseconds since the Unix epoch.
    pub created_at: u64,
    /// The branch that was checked out, or the commit if HEAD was detached.
    pub head: String,
    /// The restore point that the undo recorded here restored.
    pub reverts: Option<UndoId>,
    /// Whether the end of the operation was recorded. If not, the app stopped in the middle of it.
    pub finished: bool,
    /// Refs the operation changed.
    pub changed_refs: Vec<String>,
    /// How many files the operation changed, in the worktree or in the index.
    pub changed_files: usize,
    pub uncovered: Vec<Uncovered>,
}

/// The restore points of a worktree.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UndoHistory {
    /// What Undo reverts.
    pub undo: Option<UndoEntry>,
    /// What Redo reverts: the state recorded by the last undo.
    pub redo: Option<UndoEntry>,
    /// All of them, newest first.
    pub entries: Vec<UndoEntry>,
}

/// Something that changed since the operation, which an undo would overwrite.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum UndoConflict {
    /// The end of the operation was not recorded: what changed since is unknown.
    Unfinished,
    Head,
    Ref {
        name: String,
    },
    Stashes,
    /// A merge, a rebase... was started, continued or ended.
    OperationInProgress,
    Index,
    File {
        path: RepoPath,
    },
}

/// What an undo would do.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UndoPreview {
    pub entry: UndoEntry,
    pub conflicts: Vec<UndoConflict>,
    /// Refs that move, appear or disappear.
    pub refs: Vec<String>,
    /// Files that are written.
    pub written: Vec<RepoPath>,
    /// Files that are deleted.
    pub deleted: Vec<RepoPath>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum UndoOutcome {
    Done {
        /// Undo this one to redo. `None` if there was nothing left to change.
        redo: Option<UndoId>,
    },
    /// Nothing was done. Ask the user, then call again with `force`.
    ChangedSince { conflicts: Vec<UndoConflict> },
}

/// Runs a destructive operation with a restore point around it. If the operation changes nothing,
/// no restore point is kept, and the id is `None`.
///
/// The operation does not start if the state cannot be recorded.
pub async fn protect<T>(
    git: &Git,
    request: SnapshotRequest,
    operation: impl AsyncFnOnce() -> Result<T>,
) -> Result<(T, Option<UndoId>)> {
    let id = snapshot(git, request).await?;
    let result = operation().await;
    // Also after a failure or a cancellation, which can leave changes.
    let git = git.with_cancel(tokio_util::sync::CancellationToken::new());
    let finished = finish(&git, &id).await;
    let value = result?;
    // The operation succeeded, which matters more: the restore point stays, marked as unfinished.
    Ok((value, finished.unwrap_or(Some(id))))
}

/// Records the current state. Call [`finish`] once the operation ended, whatever its result, or
/// use [`protect`] which does.
pub async fn snapshot(git: &Git, request: SnapshotRequest) -> Result<UndoId> {
    let place = Place::find(git).await?;
    let scope = capture::Scope::new(&place, &request).await?;
    let captured = capture::capture(&place, &scope, true).await?;

    let mut refused = Vec::new();
    for item in &captured.state.uncovered {
        let is_tracked = item.is_tracked && item.reason != UncoveredReason::Submodule;
        let is_at_risk = match &request.at_risk {
            AtRisk::Tracked => is_tracked,
            AtRisk::Checkout(revision) => {
                is_tracked || (!item.is_tracked && is_in_the_way(git, revision, &item.path).await?)
            }
            AtRisk::Everything => true,
            AtRisk::Paths(paths) => paths.iter().any(|path| overlap(path, &item.path)),
        };
        if is_at_risk {
            refused.push(item);
        }
    }
    if let Some(first) = refused.first() {
        return Err(GitError::new(
            GitErrorKind::Unsupported,
            format!(
                "cannot make this operation undoable: '{}' cannot be saved{}",
                first.path.display(),
                match refused.len() {
                    1 => String::new(),
                    count => format!(", nor can {} others", count - 1),
                }
            ),
        ));
    }

    let entry = new_entry(&captured, request.operation, request.detail);
    store::save(&place, &entry, &captured, None).await?;
    // Expired entries are only a waste of space: never a reason to refuse the operation.
    let _ = store::prune_at(&place, entry.created_at).await;
    Ok(entry.id)
}

/// Whether checking out a revision needs the place of this path: something has the same path there,
/// or a file has that of one of its parents.
async fn is_in_the_way(git: &Git, revision: &Revision, path: &RepoPath) -> Result<bool> {
    let bytes = path
        .as_bytes()
        .strip_suffix(b"/")
        .unwrap_or(path.as_bytes());
    let ends = (0..bytes.len()).filter(|index| bytes[*index] == b'/');
    let mut paths: Vec<RepoPath> = ends.map(|end| RepoPath::from_git(&bytes[..end])).collect();
    let itself = RepoPath::from_git(bytes);
    paths.push(itself.clone());
    let output = git
        .read("ls-tree")
        .args(["-z", "--full-tree", "--format=%(objecttype) %(path)"])
        .rev(revision)
        .paths(&paths)
        .run()
        .await?;
    // `ls-tree` enters the parents that it is given, but lists those that are not directories.
    let is_obstacle = |entry: &[u8]| match entry.strip_prefix(b"tree ") {
        Some(path) => path == itself.as_bytes(),
        None => true,
    };
    Ok(output.nul_fields().any(is_obstacle))
}

/// Records what the operation changed. Returns `None` if that is nothing: the restore point is
/// deleted then.
///
/// Can be called again when an operation continues, as when a rebase stops and starts again: it is
/// then undone as a whole.
pub async fn finish(git: &Git, id: &UndoId) -> Result<Option<UndoId>> {
    let place = Place::find(git).await?;
    let mut saved = store::load(&place, id).await?;
    let before_index = saved.index_entries(&place).await?;
    // The operation may have made some of these files ignored.
    let also = saved.state.files.keys().cloned().collect();
    let after = capture::capture_with(&place, &saved.state.scope, &also, false).await?;
    let effects = Effects::between(&saved.state, &before_index, &after);
    if effects.is_empty() {
        store::delete(&place, id).await?;
        return Ok(None);
    }
    saved.entry.finished = true;
    saved.entry.changed_refs = effects.refs.keys().cloned().collect();
    saved.entry.changed_files = effects.changed_files();
    store::update(&place, &saved, &effects).await?;
    Ok(Some(id.clone()))
}

/// Deletes a restore point, for an operation that turned out to lose nothing.
pub async fn discard(git: &Git, id: &UndoId) -> Result<()> {
    store::delete(&Place::find(git).await?, id).await
}

/// The restore points of this worktree, and those the next undo and redo will use.
pub async fn history(git: &Git) -> Result<UndoHistory> {
    let place = Place::find(git).await?;
    let mut entries = store::list(&place).await?;
    let (undo, redo) = next_steps(&entries);
    entries.reverse();
    Ok(UndoHistory {
        undo,
        redo,
        entries,
    })
}

/// Replays the history, oldest first, to find which restore points are still to be undone.
fn next_steps(entries: &[UndoEntry]) -> (Option<UndoEntry>, Option<UndoEntry>) {
    let mut undo: Vec<&UndoEntry> = Vec::new();
    let mut redo: Vec<&UndoEntry> = Vec::new();
    for entry in entries {
        match &entry.reverts {
            None => {
                undo.push(entry);
                redo.clear();
            }
            Some(target) => {
                let is_target = |other: &&UndoEntry| other.id == *target;
                if redo.iter().any(is_target) {
                    redo.retain(|other| other.id != *target);
                    undo.push(entry);
                } else {
                    // Also when the target expired: this is still what reverts the last undo.
                    undo.retain(|other| other.id != *target);
                    redo.push(entry);
                }
            }
        }
    }
    (undo.last().copied().cloned(), redo.last().copied().cloned())
}

fn new_entry(captured: &capture::Captured, operation: String, detail: Option<String>) -> UndoEntry {
    let (id, created_at) = store::new_id();
    UndoEntry {
        id,
        operation,
        detail,
        created_at,
        head: captured.state.head.label(),
        reverts: None,
        finished: false,
        changed_refs: Vec::new(),
        changed_files: 0,
        uncovered: captured.state.uncovered.clone(),
    }
}

/// Whether one of the paths is the other, or a directory that contains it.
fn overlap(a: &RepoPath, b: &RepoPath) -> bool {
    let a = a.as_bytes().strip_suffix(b"/").unwrap_or(a.as_bytes());
    let b = b.as_bytes().strip_suffix(b"/").unwrap_or(b.as_bytes());
    let contains = |outer: &[u8], inner: &[u8]| {
        inner
            .strip_prefix(outer)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with(b"/"))
    };
    contains(a, b) || contains(b, a)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(text: &str) -> UndoId {
        UndoId::try_from(text.to_owned()).unwrap()
    }

    fn entry(name: &str, reverts: Option<&str>) -> UndoEntry {
        UndoEntry {
            id: id(name),
            operation: "reset".into(),
            detail: None,
            created_at: 0,
            head: "main".into(),
            reverts: reverts.map(id),
            finished: true,
            changed_refs: Vec::new(),
            changed_files: 0,
            uncovered: Vec::new(),
        }
    }

    #[test]
    fn undo_and_redo_walk_the_history() {
        let mut entries = Vec::new();
        let mut step = |name: &str, reverts: Option<&str>| {
            entries.push(entry(name, reverts));
            let (undo, redo) = next_steps(&entries);
            let name = |entry: Option<UndoEntry>| entry.map(|entry| entry.id.0);
            (name(undo), name(redo))
        };
        let expect = |undo: &str, redo: &str| {
            let name = |name: &str| (!name.is_empty()).then(|| name.to_owned());
            (name(undo), name(redo))
        };
        assert_eq!(step("a1", None), expect("a1", ""));
        assert_eq!(step("a2", None), expect("a2", ""));
        assert_eq!(step("b2", Some("a2")), expect("a1", "b2"));
        assert_eq!(step("b1", Some("a1")), expect("", "b1"));
        assert_eq!(step("c1", Some("b1")), expect("c1", "b2"));
        assert_eq!(step("c2", Some("b2")), expect("c2", ""));
        assert_eq!(step("d2", Some("c2")), expect("c1", "d2"));
        assert_eq!(step("e0", None), expect("e0", ""));
    }

    #[test]
    fn ids_cannot_leave_their_namespace() {
        for bad in ["", "-1", "../heads/main", "a/b", "A", "1 2", "1\n"] {
            assert!(UndoId::try_from(bad.to_owned()).is_err(), "{bad:?}");
        }
        assert!(UndoId::try_from(store::new_id().0.0).is_ok());
    }

    #[test]
    fn overlapping_paths() {
        let path = |path: &str| RepoPath::new(path).unwrap();
        assert!(overlap(&path("a"), &path("a/")));
        assert!(overlap(&path("a/b"), &path("a/")));
        assert!(overlap(&path("a"), &path("a/b")));
        assert!(!overlap(&path("a"), &path("ab")));
    }
}
