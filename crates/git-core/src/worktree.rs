//! Linked worktrees: several checkouts of one repository.
//!
//! The host opens one as a repository of its own with [`crate::repo::open`].

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, GitErrorKind, Result},
    files::DiskPath,
    parse::split_once,
    path::RepoPath,
    repo::{self, Head},
    runner::{Feature, Git},
    status::{FileKind, StatusOptions, UntrackedFiles, status},
    text,
    validate::{BranchName, Revision, no_nul},
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Worktree {
    pub path: DiskPath,
    /// `None` for a bare repository and before the first commit.
    pub head: Option<String>,
    /// Short name. `None` if detached.
    pub branch: Option<String>,
    pub is_detached: bool,
    pub is_bare: bool,
    /// The main one, which cannot be moved or removed.
    pub is_main: bool,
    /// The one of the handle used to list.
    pub is_current: bool,
    /// The reason of the lock, possibly empty. `None` if not locked.
    pub lock_reason: Option<String>,
    /// Why `prune` would forget it: usually its directory was deleted. `None` if it is fine.
    pub prunable_reason: Option<String>,
}

pub async fn list(git: &Git) -> Result<Vec<Worktree>> {
    let output = git
        .read("worktree")
        .args(["list", "--porcelain", "-z"])
        .run()
        .await?;
    let current = git.cwd().canonicalize().ok();
    let mut worktrees: Vec<Worktree> = Vec::new();
    let mut entry: Option<Worktree> = None;
    for line in output.nul_fields() {
        let (key, value) = split_once(line, b' ').unwrap_or((line, b""));
        if key == b"worktree" {
            let path = DiskPath::from_git(value.to_vec())?;
            entry = Some(Worktree {
                is_current: current.is_some() && path.as_path().canonicalize().ok() == current,
                path,
                head: None,
                branch: None,
                is_detached: false,
                is_bare: false,
                is_main: worktrees.is_empty(),
                lock_reason: None,
                prunable_reason: None,
            });
        } else if line.is_empty() {
            worktrees.extend(entry.take().filter(|worktree| !is_temporary(worktree)));
        } else if let Some(entry) = &mut entry {
            match key {
                // A new branch without commits has a null id.
                b"HEAD" => {
                    entry.head = value
                        .iter()
                        .any(|byte| *byte != b'0')
                        .then(|| text::lossy(value));
                }
                b"branch" => {
                    let name = text::escape(value);
                    entry.branch = Some(
                        name.strip_prefix("refs/heads/")
                            .map_or_else(|| name.clone(), str::to_owned),
                    );
                }
                b"detached" => entry.is_detached = true,
                b"bare" => entry.is_bare = true,
                b"locked" => entry.lock_reason = Some(text::lossy(value)),
                b"prunable" => entry.prunable_reason = Some(text::lossy(value)),
                _ => {}
            }
        }
    }
    worktrees.extend(entry);
    Ok(worktrees)
}

/// Whether this is the worktree that a rebase plan is making, or left behind.
fn is_temporary(worktree: &Worktree) -> bool {
    let name = worktree.path.as_path().file_name().unwrap_or_default();
    name.to_string_lossy()
        .starts_with(crate::rebase::PLAN_WORKTREE_PREFIX)
}

/// What removing a worktree, or emptying a submodule, would delete with it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WorktreeContent {
    /// Tracked files with changes, in conflict or not.
    pub changed: Vec<RepoPath>,
    /// A new directory counts as one entry.
    pub untracked: Vec<RepoPath>,
    /// Ignored files and directories. `remove` deletes them without asking for `force`.
    pub ignored: Vec<RepoPath>,
    /// Commits of a detached HEAD that no branch nor tag leads to.
    pub only_here: u32,
}

/// What is only in `inside`.
pub(crate) async fn files_of(inside: &Git) -> Result<WorktreeContent> {
    let options = StatusOptions {
        untracked: UntrackedFiles::Directories,
        ignored: true,
    };
    let mut content = WorktreeContent::default();
    for file in status(inside, &options).await?.files {
        match file.kind {
            FileKind::Tracked | FileKind::Conflicted => content.changed.push(file.path),
            FileKind::Untracked => content.untracked.push(file.path),
            FileKind::Ignored => content.ignored.push(file.path),
        }
    }
    if let Head::Detached { oid } = repo::head(inside).await? {
        let count = inside
            .read("rev-list")
            .args(["--count", &oid])
            .args(["--not", "--branches", "--tags", "--remotes"])
            .run()
            .await?;
        content.only_here = count
            .text()
            .parse()
            .map_err(|_| GitError::parse("a number of commits", count.text()))?;
    }
    Ok(content)
}

/// Reads a worktree of this repository from another one. Read it again just before a removal.
pub async fn content(git: &Git, path: &DiskPath) -> Result<WorktreeContent> {
    // Only in a directory that git knows: nothing runs in another one.
    let worktree = list(git).await?;
    let real = |path: &DiskPath| std::fs::canonicalize(path.as_path()).ok();
    let wanted = real(path);
    let worktree = worktree.iter().find(|worktree| {
        worktree.path == *path || (wanted.is_some() && real(&worktree.path) == wanted)
    });
    if worktree.is_none_or(|worktree| worktree.is_bare) {
        return Err(GitError::new(
            GitErrorKind::PathNotFound,
            format!("'{}' is not a worktree", path.as_path().display()),
        ));
    }
    files_of(&git.at(path.as_path())).await
}

/// What a new worktree checks out.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(export)]
pub enum WorktreeCheckout {
    /// An existing branch, or a new one tracking the remote branch of that name.
    Branch { name: BranchName },
    NewBranch {
        name: BranchName,
        /// HEAD if not given.
        #[serde(default)]
        #[ts(optional)]
        start: Option<Revision>,
        /// Moves the branch if it exists. **Destructive**.
        #[serde(default)]
        #[ts(as = "Option<_>", optional)]
        reset: bool,
    },
    Detached {
        /// HEAD if not given.
        #[serde(default)]
        #[ts(optional)]
        revision: Option<Revision>,
    },
    /// A new branch without history. Needs git 2.42.
    Orphan { name: BranchName },
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct AddWorktreeOptions {
    /// Leaves the directory empty.
    #[ts(as = "Option<_>", optional)]
    pub no_checkout: bool,
    #[ts(as = "Option<_>", optional)]
    pub lock: bool,
    /// With `lock`.
    pub lock_reason: Option<String>,
    /// Even if the branch is checked out elsewhere.
    #[ts(as = "Option<_>", optional)]
    pub force: bool,
}

/// Creates a worktree in `path`, which must not exist or be empty. Runs the `post-checkout` hook.
/// **Destructive** with [`WorktreeCheckout::NewBranch::reset`].
pub async fn add(
    git: &Git,
    path: &DiskPath,
    checkout: &WorktreeCheckout,
    options: &AddWorktreeOptions,
) -> Result<()> {
    let mut cmd = git
        .write("worktree")
        .arg("add")
        .arg_if(options.force, "--force")
        .arg_if(options.no_checkout, "--no-checkout")
        .arg_if(options.lock, "--lock");
    if options.lock
        && let Some(reason) = &options.lock_reason
    {
        cmd = cmd.arg(format!("--reason={}", no_nul("the reason", reason)?));
    }
    let start = match checkout {
        WorktreeCheckout::Branch { name } => Some(name.as_str().to_owned()),
        WorktreeCheckout::NewBranch { name, start, reset } => {
            cmd = cmd.arg(if *reset { "-B" } else { "-b" }).arg(name);
            Some(
                start
                    .as_ref()
                    .map_or_else(|| "HEAD".to_owned(), Revision::to_string),
            )
        }
        WorktreeCheckout::Detached { revision } => {
            cmd = cmd.arg("--detach");
            Some(match revision {
                Some(revision) => repo::resolve(git, revision).await?,
                None => "HEAD".to_owned(),
            })
        }
        WorktreeCheckout::Orphan { name } => {
            git.require(Feature::WorktreeOrphan)?;
            cmd = cmd.args(["--orphan", "-b"]).arg(name);
            None
        }
    };
    cmd.rev(path).revs(start).run().await?;
    Ok(())
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct RemoveWorktreeOptions {
    /// Even with changes or untracked files, **which are lost**.
    #[ts(as = "Option<_>", optional)]
    pub force: bool,
    /// Even if it is locked. Implies `force`.
    #[ts(as = "Option<_>", optional)]
    pub locked: bool,
}

/// Deletes the directory of a worktree and forgets it. The branch stays.
///
/// **Destructive** with `force`: the changes of *that* worktree are lost, so the restore point must
/// be taken with a handle on it.
pub async fn remove(git: &Git, path: &DiskPath, options: &RemoveWorktreeOptions) -> Result<()> {
    git.write("worktree")
        .arg("remove")
        .arg_if(options.force || options.locked, "--force")
        .arg_if(options.locked, "--force")
        .rev(path)
        .run()
        .await?;
    Ok(())
}

/// Moves the directory of a worktree. `force` is needed if it is locked.
pub async fn relocate(git: &Git, path: &DiskPath, new_path: &DiskPath, force: bool) -> Result<()> {
    git.write("worktree")
        .arg("move")
        .arg_if(force, "--force")
        .arg_if(force, "--force")
        .rev(path)
        .rev(new_path)
        .run()
        .await?;
    Ok(())
}

/// Keeps a worktree from being pruned, moved or removed, as when it is on a removable drive.
pub async fn lock(git: &Git, path: &DiskPath, reason: Option<&str>) -> Result<()> {
    let mut cmd = git.write("worktree").arg("lock");
    if let Some(reason) = reason {
        cmd = cmd.arg(format!("--reason={}", no_nul("the reason", reason)?));
    }
    cmd.rev(path).run().await?;
    Ok(())
}

pub async fn unlock(git: &Git, path: &DiskPath) -> Result<()> {
    git.write("worktree").arg("unlock").rev(path).run().await?;
    Ok(())
}

/// Forgets the worktrees whose directory is gone, except locked ones, and returns what git says
/// about each. With `dry_run`, only tells. Their files are already gone, but a detached HEAD can be
/// the last reference to some commits.
pub async fn prune(git: &Git, dry_run: bool) -> Result<Vec<String>> {
    let output = git
        .write("worktree")
        // Without it, git waits `gc.worktreePruneExpire` after the directory disappears.
        .args(["prune", "--verbose", "--expire=now"])
        .arg_if(dry_run, "--dry-run")
        .run()
        .await?;
    let said = [text::lossy(&output.stdout), output.stderr].concat();
    Ok(said.lines().map(str::to_owned).collect())
}

/// Repairs the links between the repository and worktrees that were moved by hand. Give their new
/// places.
pub async fn repair(git: &Git, paths: &[DiskPath]) -> Result<()> {
    git.write("worktree")
        .arg("repair")
        .revs(paths)
        .run()
        .await?;
    Ok(())
}
