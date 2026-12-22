//! Creating, switching, renaming, deleting and comparing branches.
//!
//! **Destructive**: [`delete_branch`] with `force`, [`create_branch`] with `force`,
//! [`rename_branch`] with `force`, and [`switch`] with [`LocalChanges::Discard`] or
//! [`LocalChanges::Merge`] or a forced new branch. The caller takes a restore point first.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, GitErrorKind, Result},
    file_ops::unmerged_paths,
    merge,
    outcome::AutostashWatch,
    parse::Fields,
    path::RepoPath,
    repo,
    runner::{Cmd, Git},
    stash::{self, StashApplyOutcome, StashPushOptions, StashRef},
    status::{FileKind, StatusOptions, status},
    text,
    validate::{BranchName, FullRefName, Revision, no_nul},
};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct CreateBranchOptions {
    /// HEAD if not given.
    pub start: Option<Revision>,
    /// Whether to follow the start point. The configuration decides if not given.
    pub track: Option<bool>,
    /// Moves the branch if it exists.
    #[ts(as = "Option<_>", optional)]
    pub force: bool,
}

/// Creates a branch without switching to it. **Destructive** with `force`.
pub async fn create_branch(
    git: &Git,
    name: &BranchName,
    options: &CreateBranchOptions,
) -> Result<()> {
    git.write("branch")
        .arg_if(options.force, "--force")
        .arg_if(options.track == Some(true), "--track")
        .arg_if(options.track == Some(false), "--no-track")
        .rev(name)
        .revs(&options.start)
        .run()
        .await?;
    Ok(())
}

/// Where to go.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum SwitchTarget {
    Branch {
        name: BranchName,
    },
    /// Creates a branch and switches to it. To check out a remote branch, start from
    /// `refs/remotes/<remote>/<name>` and track it.
    NewBranch {
        name: BranchName,
        #[serde(default)]
        #[ts(optional)]
        start: Option<Revision>,
        #[serde(default)]
        #[ts(optional)]
        track: Option<bool>,
        /// Moves the branch if it exists.
        #[serde(default)]
        #[ts(as = "Option<_>", optional)]
        force: bool,
    },
    /// A commit, without a branch.
    Detached {
        revision: Revision,
    },
    /// A new branch without history.
    Orphan {
        name: BranchName,
        /// Keeps the files of `start` staged, instead of starting from an empty worktree.
        #[serde(default)]
        #[ts(as = "Option<_>", optional)]
        keep_files: bool,
        /// Only with `keep_files`. HEAD if not given.
        #[serde(default)]
        #[ts(optional)]
        start: Option<Revision>,
    },
}

/// What to do with the changes that are not committed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum LocalChanges {
    /// Carries them over, or does not switch if the target changes the same files.
    #[default]
    Keep,
    /// Merges them into the target, possibly with conflicts.
    Merge,
    /// Stashes them, untracked files included, and leaves the stash.
    Stash,
    /// Stashes them and applies the stash after switching.
    StashAndReapply,
    /// Loses them.
    Discard,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum SwitchOutcome {
    Switched {
        /// The stash that still holds the changes.
        stash: Option<StashRef>,
        /// Files in conflict after merging or applying the local changes.
        conflicts: Vec<RepoPath>,
        /// Files of the stash that could not be restored because others are in the way.
        not_restored: Vec<RepoPath>,
    },
    /// Nothing changed: local files would be overwritten.
    Blocked {
        /// Tracked files with changes.
        files: Vec<RepoPath>,
        /// Untracked files that exist in the target.
        untracked: Vec<RepoPath>,
    },
}

/// Changes what is checked out. **Destructive** with [`LocalChanges::Discard`] and
/// [`LocalChanges::Merge`], or when forcing a new branch.
pub async fn switch(
    git: &Git,
    target: &SwitchTarget,
    changes: LocalChanges,
) -> Result<SwitchOutcome> {
    // Checked first, so that nothing is stashed for a switch that cannot work.
    let destination = destination(git, target).await?;
    let stashing = matches!(changes, LocalChanges::Stash | LocalChanges::StashAndReapply);
    // Stashing needs a commit to start from.
    let stash = if stashing && repo::try_resolve(git, &Revision::head()).await?.is_some() {
        let message = match target {
            SwitchTarget::Detached { revision } => format!("Before switching to {revision}"),
            SwitchTarget::Branch { name }
            | SwitchTarget::NewBranch { name, .. }
            | SwitchTarget::Orphan { name, .. } => format!("Before switching to {name}"),
        };
        let options = StashPushOptions {
            message: Some(message),
            include_untracked: true,
            ..StashPushOptions::default()
        };
        stash::push(git, &options).await?
    } else {
        None
    };

    let autostash = match changes {
        LocalChanges::Merge => Some(AutostashWatch::new(git).await?),
        _ => None,
    };
    let command = command(git, target, &destination, changes);
    if let Err(error) = command.run().await {
        if let Some(stash) = &stash {
            // Back to where the user was.
            stash::pop(git, stash, true).await?;
        }
        if error.is(GitErrorKind::DirtyWorktree) {
            return blocked(git, destination.as_deref(), error).await;
        }
        return Err(error);
    }

    let mut not_restored = Vec::new();
    let mut kept = stash;
    let mut conflicts = Vec::new();
    match (changes, &kept) {
        (LocalChanges::Merge, _) => {
            conflicts = unmerged_paths(git).await?;
            // Since git 2.56, conflicting changes are also in the stash.
            if let Some(autostash) = &autostash {
                let oid = autostash.kept(git).await?;
                kept = oid.map(|oid| StashRef { index: 0, oid });
            }
        }
        (LocalChanges::StashAndReapply, Some(stash)) => {
            match stash::pop(git, stash, false).await? {
                StashApplyOutcome::Applied => kept = None,
                StashApplyOutcome::Conflicts { files } => conflicts = files,
                StashApplyOutcome::Blocked { files } => not_restored = files,
            }
        }
        _ => {}
    }
    Ok(SwitchOutcome::Switched {
        stash: kept,
        conflicts,
        not_restored,
    })
}

/// The commit whose files will be checked out, or `None` for an empty worktree.
async fn destination(git: &Git, target: &SwitchTarget) -> Result<Option<String>> {
    let revision = match target {
        SwitchTarget::Branch { name } => Revision::from(name.clone()),
        SwitchTarget::Detached { revision } => revision.clone(),
        SwitchTarget::NewBranch {
            start: Some(start), ..
        } => start.clone(),
        SwitchTarget::Orphan {
            keep_files: true,
            start: Some(start),
            ..
        } => start.clone(),
        SwitchTarget::Orphan {
            keep_files: false, ..
        } => return Ok(None),
        // HEAD, which may have no commit yet.
        _ => return repo::try_resolve(git, &Revision::head()).await,
    };
    repo::resolve(git, &revision).await.map(Some)
}

fn command(
    git: &Git,
    target: &SwitchTarget,
    destination: &Option<String>,
    changes: LocalChanges,
) -> Cmd {
    let command = match target {
        // `switch --orphan` empties the worktree; only `checkout` keeps the files.
        SwitchTarget::Orphan {
            keep_files: true, ..
        } => git.write("checkout"),
        _ => git.write("switch"),
    }
    .arg("--quiet")
    .arg_if(changes == LocalChanges::Merge, "--merge");
    let discard = changes == LocalChanges::Discard;
    match target {
        SwitchTarget::Branch { name } => command
            .arg("--no-guess")
            .arg_if(discard, "--discard-changes")
            .rev(name),
        SwitchTarget::NewBranch {
            name,
            start,
            track,
            force,
        } => command
            .arg_if(discard, "--discard-changes")
            .arg_if(*track == Some(true), "--track")
            .arg_if(*track == Some(false), "--no-track")
            .arg(format!(
                "--{}={name}",
                if *force { "force-create" } else { "create" }
            ))
            // Not resolved, so that git can follow a branch.
            .revs(start),
        SwitchTarget::Detached { .. } => command
            .arg_if(discard, "--discard-changes")
            .arg("--detach")
            .revs(destination),
        SwitchTarget::Orphan {
            name,
            keep_files: false,
            ..
        } => command
            .arg_if(discard, "--discard-changes")
            .arg(format!("--orphan={name}")),
        SwitchTarget::Orphan { name, start, .. } => command
            .arg_if(discard, "--force")
            .arg("--orphan")
            .arg(name)
            .revs(start.as_ref().and(destination.as_ref())),
    }
}

/// Finds the files that made git refuse. Its own list cannot be parsed reliably.
async fn blocked(git: &Git, destination: Option<&str>, error: GitError) -> Result<SwitchOutcome> {
    let local = status(git, &StatusOptions::default()).await?;
    let head = repo::try_resolve(git, &Revision::head()).await?;
    let (mut changed, mut present) = (None, HashSet::new());
    if let Some(destination) = destination {
        present = tree_paths(git, destination).await?;
        if let Some(head) = &head {
            let output = git
                .read("diff")
                .args(["--name-only", "--no-renames", "-z"])
                .rev(head)
                .rev(destination)
                .paths([])
                .run()
                .await?;
            changed = Some(
                output
                    .nul_fields()
                    .map(RepoPath::from_git)
                    .collect::<HashSet<_>>(),
            );
        }
    }
    let mut files = Vec::new();
    let mut all_changed = Vec::new();
    let mut untracked = Vec::new();
    for file in local.files {
        match file.kind {
            FileKind::Untracked if present.contains(&file.path) => untracked.push(file.path),
            FileKind::Tracked => {
                let differs = |path: &RepoPath| {
                    changed
                        .as_ref()
                        .is_none_or(|changed| changed.contains(path))
                };
                if differs(&file.path) || file.original_path.as_ref().is_some_and(differs) {
                    files.push(file.path.clone());
                }
                all_changed.push(file.path);
            }
            _ => {}
        }
    }
    if files.is_empty() && untracked.is_empty() {
        files = all_changed;
    }
    if files.is_empty() && untracked.is_empty() {
        return Err(error);
    }
    Ok(SwitchOutcome::Blocked { files, untracked })
}

async fn tree_paths(git: &Git, commit: &str) -> Result<HashSet<RepoPath>> {
    let output = git
        .read("ls-tree")
        .args(["-r", "--name-only", "--full-tree", "-z"])
        .rev(commit)
        .run()
        .await?;
    Ok(output.nul_fields().map(RepoPath::from_git).collect())
}

/// Renames a branch, the current one included, with its configuration. **Destructive** with
/// `force`, which replaces a branch of the new name.
pub async fn rename_branch(
    git: &Git,
    from: &BranchName,
    to: &BranchName,
    force: bool,
) -> Result<()> {
    git.write("branch")
        .arg("--move")
        .arg_if(force, "--force")
        .rev(from)
        .rev(to)
        .run()
        .await?;
    Ok(())
}

/// A commit in a list of differences between branches.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ComparedCommit {
    pub oid: String,
    pub subject: String,
    pub author_name: String,
    /// Commit date, in seconds since the Unix epoch.
    pub time: i64,
}

/// How many commits lists are limited to. The totals are exact.
const LIST_LIMIT: usize = 200;

/// The commits selected by `rev-list` arguments, the most recent first.
async fn commit_list(git: &Git, revs: &[String]) -> Result<Vec<ComparedCommit>> {
    let output = git
        .read("log")
        .args([
            "-z",
            "--no-show-signature",
            "--no-decorate",
            "--encoding=UTF-8",
            "--format=%H%x00%s%x00%aN%x00%ct",
        ])
        .arg(format!("--max-count={LIST_LIMIT}"))
        .revs(revs)
        .paths([])
        .run()
        .await?;
    let mut fields = Fields::new("the commits", output.nul_fields());
    let mut commits = Vec::new();
    while let Some(oid) = fields.maybe_next() {
        commits.push(ComparedCommit {
            oid: text::lossy(oid),
            subject: text::lossy(fields.next()?),
            author_name: text::lossy(fields.next()?),
            time: fields.next_str()?.parse().unwrap_or(0),
        });
    }
    Ok(commits)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum DeleteBranchOutcome {
    Deleted {
        /// Where the branch was.
        oid: String,
    },
    /// Nothing was deleted. Ask, then delete with `force`.
    NotMerged {
        oid: String,
        /// Commits that are neither in the upstream nor, without one, in HEAD. At most 200.
        commits: Vec<ComparedCommit>,
        total: u32,
        /// How many of them no other branch or tag has: they would be hard to find again.
        only_here: u32,
    },
}

/// Deletes a local branch. **Destructive** with `force`.
pub async fn delete_branch(
    git: &Git,
    name: &BranchName,
    force: bool,
) -> Result<DeleteBranchOutcome> {
    let oid = repo::resolve(git, &name.clone().into()).await?;
    let result = git
        .write("branch")
        .arg("--delete")
        .arg_if(force, "--force")
        .rev(name)
        .run()
        .await;
    let error = match result {
        Ok(_) => return Ok(DeleteBranchOutcome::Deleted { oid }),
        Err(error) => error,
    };
    if force
        || !matches!(
            error.kind,
            GitErrorKind::BranchNotMerged | GitErrorKind::Unknown
        )
    {
        return Err(error);
    }
    // Git compares with the upstream if there is one, with HEAD otherwise.
    let upstream = Revision::new(format!("{}@{{upstream}}", name.as_str()))?;
    let base = match repo::try_resolve(git, &upstream).await? {
        Some(upstream) => upstream,
        None => repo::resolve(git, &Revision::head()).await?,
    };
    // The commits tell it, not the sentence.
    if merge::is_ancestor(git, &oid, &base).await? {
        return Err(error);
    }
    let range = [format!("{base}..{oid}")];
    let commits = commit_list(git, &range).await?;
    let total = count(git, &range).await?;
    let only_here = git
        .read("rev-list")
        .arg("--count")
        .arg(&oid)
        .args([
            "--not",
            "--exclude=refs/jsi-git/*",
            &format!("--exclude={}", name.full_ref()),
            "--all",
        ])
        .run()
        .await?;
    Ok(DeleteBranchOutcome::NotMerged {
        oid,
        commits,
        total,
        only_here: parse_count(&only_here.text())?,
    })
}

async fn count(git: &Git, revs: &[String]) -> Result<u32> {
    let output = git
        .read("rev-list")
        .arg("--count")
        .revs(revs)
        .paths([])
        .run()
        .await?;
    parse_count(&output.text())
}

fn parse_count(text: &str) -> Result<u32> {
    text.parse()
        .map_err(|_| GitError::parse("a number of commits", text))
}

/// Makes a branch follow another one, local or remote, or nothing.
pub async fn set_upstream(
    git: &Git,
    branch: &BranchName,
    upstream: Option<&FullRefName>,
) -> Result<()> {
    let command = git.write("branch");
    match upstream {
        Some(upstream) => command.arg(format!("--set-upstream-to={upstream}")),
        None => command.arg("--unset-upstream"),
    }
    .rev(branch)
    .run()
    .await?;
    Ok(())
}

fn description_key(branch: &BranchName) -> String {
    format!("branch.{branch}.description")
}

/// The description of a branch, used by `request-pull` and `format-patch`.
pub async fn description(git: &Git, branch: &BranchName) -> Result<Option<String>> {
    let output = git
        .read("config")
        .args(["--null", "--get"])
        .arg(description_key(branch))
        .ok_codes(&[0, 1]) // 1: not set
        .run()
        .await?;
    Ok(output
        .nul_fields()
        .next()
        .map(|value| text::lossy(value).trim_end().to_owned()))
}

/// Sets the description of a branch, or removes it if `None` or blank.
pub async fn set_description(
    git: &Git,
    branch: &BranchName,
    description: Option<&str>,
) -> Result<()> {
    match description.filter(|text| !text.trim().is_empty()) {
        Some(value) => {
            git.write("config")
                .arg("--replace-all")
                .arg(description_key(branch))
                .arg(no_nul("the description", value)?)
                .run()
                .await?;
        }
        None => {
            git.write("config")
                .arg("--unset-all")
                .arg(description_key(branch))
                .ok_codes(&[0, 5]) // 5: not set
                .run()
                .await?;
        }
    }
    Ok(())
}

/// The differences between two branches, or any two revisions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BranchComparison {
    /// Empty for unrelated histories.
    pub merge_bases: Vec<String>,
    /// Commits only on the left side, at most 200.
    pub only_left: Vec<ComparedCommit>,
    pub only_right: Vec<ComparedCommit>,
    pub left_total: u32,
    pub right_total: u32,
}

pub async fn compare(git: &Git, left: &Revision, right: &Revision) -> Result<BranchComparison> {
    let left = repo::resolve(git, left).await?;
    let right = repo::resolve(git, right).await?;
    let bases = git
        .read("merge-base")
        .arg("--all")
        .rev(&left)
        .rev(&right)
        .ok_codes(&[0, 1]) // 1: unrelated
        .run()
        .await?;
    let left_range = [format!("{right}..{left}")];
    let right_range = [format!("{left}..{right}")];
    Ok(BranchComparison {
        merge_bases: bases.text().lines().map(str::to_owned).collect(),
        only_left: commit_list(git, &left_range).await?,
        only_right: commit_list(git, &right_range).await?,
        left_total: count(git, &left_range).await?,
        right_total: count(git, &right_range).await?,
    })
}
