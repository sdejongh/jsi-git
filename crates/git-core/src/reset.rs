//! Moving the current branch, and restoring files from another state.
//!
//! **Destructive**: every function of this module can lose work. The caller takes a restore point
//! first.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, Result},
    path::RepoPath,
    repo,
    runner::Git,
    validate::Revision,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ResetMode {
    /// Moves the branch only.
    Soft,
    /// Also resets the index: changes stay in the worktree.
    Mixed,
    /// Also resets the worktree: local changes are lost.
    Hard,
    /// Like hard, but refuses to lose local changes.
    Keep,
    /// Like keep, to get out of a failed merge: drops staged changes and keeps unstaged ones.
    Merge,
}

/// Moves the current branch, or a detached HEAD, to a revision. HEAD if not given.
/// **Destructive.**
pub async fn reset(git: &Git, mode: ResetMode, target: Option<&Revision>) -> Result<()> {
    let target = match target {
        Some(revision) => Some(repo::resolve(git, revision).await?),
        None => None,
    };
    let command = git.write("reset").arg("--quiet").arg(match mode {
        ResetMode::Soft => "--soft",
        ResetMode::Mixed => "--mixed",
        ResetMode::Hard => "--hard",
        ResetMode::Keep => "--keep",
        ResetMode::Merge => "--merge",
    });
    match target {
        // `--` says that the id is not a file.
        Some(oid) => command.rev(oid).paths([]).run().await?,
        None => command.run().await?,
    };
    Ok(())
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct RestoreOptions {
    /// Where the content comes from. If not given: the index for the worktree alone, HEAD when
    /// the index is restored.
    pub source: Option<Revision>,
    #[ts(as = "Option<_>", optional)]
    pub worktree: bool,
    #[ts(as = "Option<_>", optional)]
    pub index: bool,
}

/// Puts files or directories back as they are in another state. Tracked files that do not exist
/// there are deleted. **Destructive.**
pub async fn restore(git: &Git, paths: &[RepoPath], options: &RestoreOptions) -> Result<()> {
    if !options.worktree && !options.index {
        return Err(GitError::invalid(
            "nothing to restore: choose the worktree, the index or both",
        ));
    }
    if paths.is_empty() {
        return Ok(());
    }
    let source = match &options.source {
        Some(revision) => Some(repo::resolve(git, revision).await?),
        None => None,
    };
    git.write("restore")
        .arg("--quiet")
        .opt("--source=", source)
        .arg_if(options.index, "--staged")
        .arg_if(options.worktree, "--worktree")
        .paths_from_stdin(paths)
        .run()
        .await?;
    Ok(())
}
