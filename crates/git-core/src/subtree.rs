//! `git subtree`: the history of another repository merged into a directory. It is a script that
//! some installations do not ship, so every function fails with `Unsupported` without it.
//!
//! These commands create commits and run hooks. They refuse to work over uncommitted changes.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, GitErrorKind, Result},
    path::RepoPath,
    runner::{Cmd, Git},
    validate::{BranchName, RemoteUrl, Revision, no_nul},
};

pub async fn is_installed(git: &Git) -> Result<bool> {
    git.has_subcommand("subtree").await
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct SubtreeOptions {
    /// Brings the other history as a single commit.
    #[ts(as = "Option<_>", optional)]
    pub squash: bool,
    /// Of the merge commit.
    pub message: Option<String>,
}

async fn command(git: &Git, action: &str, prefix: &RepoPath) -> Result<Cmd> {
    if !is_installed(git).await? {
        return Err(GitError::new(
            GitErrorKind::Unsupported,
            "git subtree is not installed",
        ));
    }
    let mut option = std::ffi::OsString::from("--prefix=");
    option.push(prefix.to_os_string()?);
    Ok(git.write("subtree").arg(action).arg(option))
}

fn with_options(cmd: Cmd, options: &SubtreeOptions) -> Result<Cmd> {
    let cmd = cmd.arg_if(options.squash, "--squash");
    Ok(match &options.message {
        Some(message) => cmd.arg(format!("--message={}", no_nul("the message", message)?)),
        None => cmd,
    })
}

/// Adds the content of a branch or tag of another repository in the directory `prefix`.
pub async fn add(
    git: &Git,
    prefix: &RepoPath,
    repository: &RemoteUrl,
    reference: &Revision,
    options: &SubtreeOptions,
) -> Result<()> {
    with_options(command(git, "add", prefix).await?, options)?
        .rev(repository)
        .rev(reference)
        .run()
        .await?;
    Ok(())
}

/// Merges what is new in the other repository. A conflict leaves a merge in progress.
///
/// `squash` must be the same as when the directory was added: git refuses to merge the full history
/// into a squashed one (`UnrelatedHistories`).
pub async fn pull(
    git: &Git,
    prefix: &RepoPath,
    repository: &RemoteUrl,
    reference: &Revision,
    options: &SubtreeOptions,
) -> Result<()> {
    with_options(command(git, "pull", prefix).await?, options)?
        .rev(repository)
        .rev(reference)
        .run()
        .await?;
    Ok(())
}

/// Merges a commit that is already here into the directory.
pub async fn merge(
    git: &Git,
    prefix: &RepoPath,
    commit: &Revision,
    options: &SubtreeOptions,
) -> Result<()> {
    with_options(command(git, "merge", prefix).await?, options)?
        .rev(commit)
        .run()
        .await?;
    Ok(())
}

/// Sends the history of the directory to a branch of the other repository.
pub async fn push(
    git: &Git,
    prefix: &RepoPath,
    repository: &RemoteUrl,
    branch: &BranchName,
) -> Result<()> {
    command(git, "push", prefix)
        .await?
        .rev(repository)
        .rev(branch)
        .run()
        .await?;
    Ok(())
}

/// Extracts the history of the directory, into a new branch if given, and returns the id of its
/// last commit.
pub async fn split(git: &Git, prefix: &RepoPath, branch: Option<&BranchName>) -> Result<String> {
    let output = command(git, "split", prefix)
        .await?
        .opt("--branch=", branch)
        .run()
        .await?;
    Ok(output.text())
}
