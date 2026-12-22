//! Destroying for good what a rewrite left behind.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{
    Repository,
    objects::{Objects, Oid},
    refs,
};
use crate::{
    error::{GitError, GitErrorKind, Result},
    refs::parse_records,
    repo,
    runner::Git,
    text,
    validate::Revision,
};

/// Restore points, which keep the old commits on purpose.
const RESTORE_POINTS: &str = "refs/jsi-git/undo";
/// What restore points keep besides their own commit, such as annotated tags. Left behind, these
/// refs would keep the old commits alive.
const KEPT_BY_RESTORE_POINTS: &str = "refs/jsi-git/keep";

/// What [`purge`] would destroy, and what would prevent it from being complete.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PurgeImpact {
    /// Number of restore points of the application, which will all be lost.
    pub restore_points: u32,
    /// Refs, stashes such as `stash@{0}`, and worktrees that keep some of the old commits.
    /// Remote-tracking branches do until the new history is pushed.
    pub kept_by: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PurgeOutcome {
    /// Number of restore points destroyed.
    pub restore_points: u32,
    /// Old commits that are still there.
    pub remaining: Vec<String>,
    /// Why, as in [`PurgeImpact::kept_by`]. Can be empty if they are kept by something else, such
    /// as an index, or a pack marked with a `.keep` file.
    pub kept_by: Vec<String>,
}

/// Tells what [`purge`] would do. `old` are the commits replaced by a rewrite:
/// [`CommitMapping::old`](super::CommitMapping::old). Those that do not exist any more are ignored.
pub async fn purge_impact(git: &Git, old: &[Revision]) -> Result<PurgeImpact> {
    let repository = Repository::open(git).await?;
    let objects = Objects::new(repository.git.clone(), repository.format);
    let remaining = existing(&objects, old).await?;
    Ok(PurgeImpact {
        restore_points: restore_points(git).await?.len() as u32,
        kept_by: kept_by(&objects, &remaining).await?,
    })
}

/// Destroys all objects that nothing uses any more, such as the commits replaced by a rewrite and
/// the secrets they contain. **Destructive, and nothing can undo it.** In particular, it destroys:
///
/// - **all the restore points** of the application, for all operations and not only the rewrite:
///   nothing done before can be undone any more. The caller also clears its journal;
/// - the entries of all reflogs, in all worktrees, about commits that no ref contains;
/// - all commits, files and dropped stashes that could still be recovered from the object
///   database, including those lost before the rewrite and unrelated to it.
///
/// Refs, stashes, the index and the files of the worktrees do not change. This only cleans this
/// repository: a remote, its forks and other clones keep what they received.
///
/// Fails if an operation such as a rebase is in progress, because it needs old commits.
pub async fn purge(git: &Git, old: &[Revision]) -> Result<PurgeOutcome> {
    let original = git;
    let repository = Repository::open(git).await?;
    let git = &repository.git;
    let objects = Objects::new(git.clone(), repository.format);
    let worktrees = refs::worktrees(git).await?;
    for worktree in &worktrees {
        if let Some(directory) = worktree.existing_directory()?
            && !repo::operations(&git.at(directory)).await?.is_empty()
        {
            return Err(GitError::new(
                GitErrorKind::OperationInProgress,
                format!(
                    "an operation is in progress in '{}'",
                    text::lossy(&worktree.path)
                ),
            ));
        }
    }

    let points = restore_points(git).await?;
    let kept = list_refs(git, KEPT_BY_RESTORE_POINTS).await?;
    let mut input = Vec::new();
    for name in points.iter().chain(&kept) {
        input.extend_from_slice(&[b"delete ", &name[..], b"\0\0"].concat());
    }
    if !input.is_empty() {
        git.write("update-ref")
            .args(["--stdin", "-z"])
            .stdin(input)
            .run()
            .await?;
    }

    // Not `--all`: stashes are entries of the reflog of `refs/stash`, and would be lost.
    let mut names: Vec<Vec<u8>> = refs::read(&objects)
        .await?
        .into_iter()
        .map(|reference| reference.name)
        .collect();
    names.extend(worktrees.iter().filter_map(refs::Worktree::head_name));
    for batch in names.chunks(200) {
        let names: Result<Vec<_>> = batch
            .iter()
            .map(|name| crate::path::os_string_from_bytes(name.clone()))
            .collect();
        // Fails after doing the rest if some refs have no reflog, as most tags. The first sentence is
        // the one of git 2.54, the second is that of 2.47 and before.
        let output = git
            .write("reflog")
            .args(["expire", "--expire=never", "--expire-unreachable=now"])
            .revs(names?)
            .output()
            .await?;
        let failure = output.stderr.lines().find(|line| {
            !line.contains("reflog could not be found") && !line.contains("points nowhere")
        });
        if !output.success()
            && let Some(failure) = failure
        {
            return Err(GitError::new(GitErrorKind::Unknown, failure));
        }
    }

    // As the user would run it: the grafts keep objects too, and the commit graph is written again.
    original
        .write("gc")
        .config("gc.writeCommitGraph", "true") // An old one would list destroyed commits.
        .config("gc.reflogExpire", "never")
        .config("gc.reflogExpireUnreachable", "never")
        .args(["--quiet", "--prune=now"])
        .run()
        .await?;

    let remaining = existing(&objects, old).await?;
    Ok(PurgeOutcome {
        restore_points: points.len() as u32,
        kept_by: kept_by(&objects, &remaining).await?,
        remaining: remaining.iter().map(Oid::to_string).collect(),
    })
}

async fn restore_points(git: &Git) -> Result<Vec<Vec<u8>>> {
    list_refs(git, RESTORE_POINTS).await
}

async fn list_refs(git: &Git, prefix: &str) -> Result<Vec<Vec<u8>>> {
    let output = git
        .read("for-each-ref")
        .args(["--format=%(refname)%00", prefix])
        .run()
        .await?;
    parse_records(&output, |name, _| Ok(name.to_vec()))
}

async fn existing(objects: &Objects, old: &[Revision]) -> Result<Vec<Oid>> {
    let mut oids = Vec::with_capacity(old.len());
    for revision in old {
        // Names would designate other commits by now.
        let oid = Oid::parse(revision.as_str().as_bytes())
            .map_err(|_| GitError::invalid(format!("'{revision}' is not a full commit id")))?;
        oids.push(oid);
    }
    let info = objects.info(&oids).await?;
    Ok(oids
        .into_iter()
        .zip(info)
        .filter_map(|(oid, info)| info.map(|_| oid))
        .collect())
}

async fn kept_by(objects: &Objects, old: &[Oid]) -> Result<Vec<String>> {
    if old.is_empty() {
        return Ok(Vec::new());
    }
    let worktrees = refs::worktrees(&objects.git).await?;
    let mut all = refs::read(objects).await?;
    all.extend(refs::detached_heads(&worktrees));
    let tags = refs::read_tags(objects, &all).await?;
    let mut tips: Vec<(String, Oid)> = all
        .iter()
        .filter_map(|reference| Some((text::escape(&reference.name), reference.commit(&tags)?)))
        .collect();
    tips.extend(refs::stashes(&objects.git, &worktrees).await?);
    let old: HashSet<Oid> = old.iter().copied().collect();
    Ok(refs::holders(objects, &old, &tips).await?.0)
}
