//! `git subtree`: the history of another repository merged into a directory. It is a script that
//! some installations do not ship, so every function fails with `Unsupported` without it.
//!
//! These commands create commits and run hooks. They refuse to work over uncommitted changes.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, GitErrorKind, Result},
    path::RepoPath,
    repo::{self, Head},
    runner::{Cmd, Git},
    text,
    validate::{BranchName, RemoteUrl, Revision, no_nul},
};

pub async fn is_installed(git: &Git) -> Result<bool> {
    git.has_subcommand("subtree").await
}

/// A directory that `git subtree` added. Nothing records where it comes from: ask the user.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Subtree {
    pub prefix: RepoPath,
    /// Added as a single commit: `pull` and `merge` need the same option.
    pub squash: bool,
    /// The last commit of the other repository that the history names. A merge without `squash`
    /// leaves no trace of it.
    pub commit: Option<String>,
    /// When, in seconds since the epoch.
    pub time: i64,
}

/// The directories of HEAD that `git subtree` added, found by the lines it leaves in messages.
/// Reads the whole history. Works without `git subtree`.
pub async fn list(git: &Git) -> Result<Vec<Subtree>> {
    if matches!(repo::head(git).await?, Head::Unborn { .. }) {
        return Ok(Vec::new());
    }
    let output = git
        .read("log")
        .args(["-z", "--fixed-strings", "--grep=git-subtree-dir: "])
        .args(["--no-show-signature", "--format=%ct%x00%B"])
        .run()
        .await?;
    let mut found: Vec<Subtree> = Vec::new();
    let mut fields = output.nul_fields();
    while let (Some(time), Some(message)) = (fields.next(), fields.next()) {
        let line = |key: &str| {
            let mut lines = message.split(|byte| *byte == b'\n');
            lines.find_map(|line| line.strip_prefix(key.as_bytes()))
        };
        let Some(directory) = line("git-subtree-dir: ") else {
            continue;
        };
        // Written in a message by anyone: it must be a path of this repository.
        let directory = directory.trim_ascii_end();
        let Ok(prefix) = RepoPath::new(directory.strip_suffix(b"/").unwrap_or(directory)) else {
            continue;
        };
        if found.iter().any(|subtree| subtree.prefix == prefix) {
            continue;
        }
        let present = git
            .read("ls-tree")
            .args(["-d", "-z", "--name-only", "HEAD"])
            .paths([&prefix])
            .run()
            .await?;
        if present.nul_fields().next().is_none() {
            continue;
        }
        found.push(Subtree {
            squash: line("git-subtree-mainline: ").is_none(),
            commit: line("git-subtree-split: ").map(|oid| text::lossy(oid.trim_ascii_end())),
            time: text::lossy(time)
                .parse()
                .map_err(|_| GitError::parse("a date", time.escape_ascii()))?,
            prefix,
        });
    }
    found.sort_by(|a, b| a.prefix.as_bytes().cmp(b.prefix.as_bytes()));
    Ok(found)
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
