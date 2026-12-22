//! What the change of a file means.

use std::path::{Path, PathBuf};

use git_core::rebase::PLAN_WORKTREE_PREFIX;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Part of the state of a repository. The UI reads again what depends on it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum Scope {
    /// Files and index.
    Status,
    /// HEAD, branches, tags, worktrees.
    Refs,
    /// Configuration, remotes, ignore rules.
    Config,
    Stash,
    /// A merge, a rebase... in progress.
    Operation,
}

impl Scope {
    pub const ALL: [Self; 5] = [
        Self::Status,
        Self::Refs,
        Self::Config,
        Self::Stash,
        Self::Operation,
    ];
}

/// Where the parts of a repository are. All paths are canonical.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Layout {
    /// `None` for a bare repository.
    pub worktree: Option<PathBuf>,
    pub git_dir: PathBuf,
    pub common_dir: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Change {
    /// Nothing to tell: temporary files, objects...
    None,
    Scopes(&'static [Scope]),
    /// A file of the worktree, which could be ignored by git.
    Worktree(PathBuf),
}

impl Layout {
    pub fn classify(&self, path: &Path) -> Change {
        // From the most specific to the least: they can contain each other.
        if let Ok(inside) = path.strip_prefix(&self.git_dir) {
            let private = private_scopes(inside);
            return if private.is_empty() && self.git_dir == self.common_dir {
                scopes(shared_scopes(inside))
            } else {
                scopes(private)
            };
        }
        if let Ok(inside) = path.strip_prefix(&self.common_dir) {
            return scopes(shared_scopes(inside));
        }
        let Some(inside) = self
            .worktree
            .as_ref()
            .and_then(|worktree| path.strip_prefix(worktree).ok())
        else {
            return Change::None;
        };
        // Those of submodules and nested repositories.
        if inside.components().any(|part| part.as_os_str() == ".git") {
            return Change::None;
        }
        Change::Worktree(inside.to_owned())
    }
}

fn scopes(scopes: &'static [Scope]) -> Change {
    if scopes.is_empty() {
        Change::None
    } else {
        Change::Scopes(scopes)
    }
}

fn is_temporary(path: &Path) -> bool {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    name.ends_with(".lock") || name.starts_with("jsi-git-tmp-") || name.starts_with("tmp_")
}

fn first(path: &Path) -> std::borrow::Cow<'_, str> {
    let first = path.components().next();
    first.map_or("".into(), |part| part.as_os_str().to_string_lossy())
}

fn is_plan_worktree(path: &Path) -> bool {
    let name = path.components().nth(1);
    name.is_some_and(|name| {
        let name = name.as_os_str().to_string_lossy();
        name.starts_with(PLAN_WORKTREE_PREFIX)
    })
}

/// Files that each worktree has.
fn private_scopes(path: &Path) -> &'static [Scope] {
    use Scope::{Config, Operation, Refs, Status};
    if is_temporary(path) {
        return &[];
    }
    match &*first(path) {
        "index" => &[Status],
        // Also moves during a rebase.
        "HEAD" => &[Status, Refs, Operation],
        "MERGE_HEAD"
        | "MERGE_MODE"
        | "CHERRY_PICK_HEAD"
        | "REVERT_HEAD"
        | "REBASE_HEAD"
        | "rebase-merge"
        | "rebase-apply"
        | "sequencer"
        | "BISECT_LOG"
        | "BISECT_START"
        | "BISECT_EXPECTED_REV" => &[Status, Operation],
        "config.worktree" => &[Config],
        // `info/sparse-checkout`
        "info" => &[Status, Config],
        "reftable" => &[Refs, Operation],
        _ => &[],
    }
}

/// Files that the worktrees share.
fn shared_scopes(path: &Path) -> &'static [Scope] {
    use Scope::{Config, Refs, Stash, Status};
    if is_temporary(path) {
        return &[];
    }
    match &*first(path) {
        "refs" if path.starts_with("refs/jsi-git") => &[],
        "refs" if path == Path::new("refs/stash") => &[Stash],
        // HEAD here is that of the main worktree, seen from another one.
        "refs" | "packed-refs" | "shallow" | "HEAD" => &[Refs],
        "logs" if path == Path::new("logs/refs/stash") => &[Stash],
        "reftable" => &[Refs, Stash],
        "config" => &[Config, Refs],
        // `info/exclude`, `info/attributes`
        "info" => &[Status, Config],
        // The temporary worktree of a rebase plan is nobody's business.
        "worktrees" if is_plan_worktree(path) => &[],
        // Another worktree was added, removed, or switched to another branch.
        "worktrees" => match path.components().count() {
            1 | 2 => &[Refs],
            3 if path.ends_with("HEAD") => &[Refs],
            _ => &[],
        },
        // Another commit was checked out in a submodule.
        "modules" if path.ends_with("HEAD") => &[Status],
        _ => &[],
    }
}

#[cfg(test)]
mod tests {
    use super::{Scope::*, *};

    fn layout(worktree: &str, git_dir: &str, common_dir: &str) -> Layout {
        Layout {
            worktree: Some(worktree.into()),
            git_dir: git_dir.into(),
            common_dir: common_dir.into(),
        }
    }

    #[test]
    fn main_worktree() {
        let layout = layout("/w", "/w/.git", "/w/.git");
        let change = |path: &str| layout.classify(Path::new(path));
        assert_eq!(change("/w/.git/index"), Change::Scopes(&[Status]));
        assert_eq!(change("/w/.git/refs/heads/a/b"), Change::Scopes(&[Refs]));
        assert_eq!(change("/w/.git/packed-refs"), Change::Scopes(&[Refs]));
        assert_eq!(change("/w/.git/refs/stash"), Change::Scopes(&[Stash]));
        assert_eq!(change("/w/.git/logs/refs/stash"), Change::Scopes(&[Stash]));
        assert_eq!(change("/w/.git/config"), Change::Scopes(&[Config, Refs]));
        assert_eq!(
            change("/w/.git/rebase-merge/msgnum"),
            Change::Scopes(&[Status, Operation])
        );
        assert_eq!(change("/w/a/b.txt"), Change::Worktree("a/b.txt".into()));
        for noise in [
            "/w/.git/index.lock",
            "/w/.git/refs/heads/main.lock",
            "/w/.git/objects/ab/cdef",
            "/w/.git/logs/HEAD",
            "/w/.git/FETCH_HEAD",
            "/w/.git/COMMIT_EDITMSG",
            "/w/.git/refs/jsi-git/undo/1",
            "/w/.git/jsi-git-tmp-1-2/index",
            "/w/.git/worktrees/other/index",
            "/w/lib/.git/index",
            "/elsewhere",
        ] {
            assert_eq!(change(noise), Change::None, "{noise}");
        }
    }

    #[test]
    fn linked_worktree() {
        let layout = layout("/other", "/w/.git/worktrees/other", "/w/.git");
        let change = |path: &str| layout.classify(Path::new(path));
        assert_eq!(
            change("/w/.git/worktrees/other/index"),
            Change::Scopes(&[Status])
        );
        assert_eq!(
            change("/w/.git/worktrees/other/HEAD"),
            Change::Scopes(&[Status, Refs, Operation])
        );
        assert_eq!(change("/w/.git/refs/heads/main"), Change::Scopes(&[Refs]));
        // These are those of the main worktree.
        assert_eq!(change("/w/.git/index"), Change::None);
        assert_eq!(change("/w/.git/MERGE_HEAD"), Change::None);
        assert_eq!(change("/w/file"), Change::None);
        assert_eq!(change("/other/file"), Change::Worktree("file".into()));
        assert_eq!(change("/w/.git/worktrees/third"), Change::Scopes(&[Refs]));
    }

    #[test]
    fn rebase_plans_are_not_reported() {
        let layout = layout("/r", "/r/.git", "/r/.git");
        for path in [
            "/r/.git/worktrees/jsi-git-plan-1-0",
            "/r/.git/worktrees/jsi-git-plan-1-0/HEAD",
            "/r/.git/jsi-git-plan-1-0/.git",
        ] {
            assert_eq!(layout.classify(Path::new(path)), Change::None, "{path}");
        }
    }
}
