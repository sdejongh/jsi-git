//! Showing differences in the diff program the user configured.

use super::DiffTarget;
use crate::{
    error::{GitError, GitErrorKind, Result},
    path::RepoPath,
    repo,
    runner::Git,
    validate::checked_string,
};

checked_string!(
    /// Name of a diff tool known to git, such as `meld`, or declared as `difftool.<name>.cmd`.
    DiffToolName,
    "tool name",
    |name| {
        let fits = |c: char| c.is_ascii_alphanumeric() || "-_.".contains(c);
        match name.chars().all(fits) && !name.is_empty() && !name.starts_with('-') {
            true => Ok(()),
            false => Err("only letters, digits, '-', '_' and '.' are allowed"),
        }
    }
);

/// The tool of the configuration: `diff.guitool`, otherwise `diff.tool`.
pub async fn configured_tool(git: &Git) -> Result<Option<String>> {
    for key in ["diff.guitool", "diff.tool"] {
        let output = git
            .read("config")
            .args(["--get", key])
            .ok_codes(&[0, 1])
            .run()
            .await?;
        if output.success() && !output.text().is_empty() {
            return Ok(Some(output.text()));
        }
    }
    Ok(None)
}

/// Opens the differences of some files (all if `paths` is empty) in an external tool, one after
/// the other, and returns when the tool is closed. Cancelling closes it.
///
/// **Runs a user command**: the tool named by `tool` or by [`configured_tool`], with the command
/// line of `difftool.<name>.cmd` or `.path` if the **user's git configuration** (global or
/// `.git/config`, neither of which is cloned) declares one. Repository content cannot choose it.
/// The tool inherits the environment of the runner (`LC_ALL=C.UTF-8`).
///
/// Without any configured tool this fails, rather than letting git guess a terminal program that
/// nobody would see.
pub async fn external(
    git: &Git,
    target: &DiffTarget,
    paths: &[RepoPath],
    tool: Option<&DiffToolName>,
) -> Result<()> {
    let tool = match tool {
        Some(tool) => tool.clone(),
        None => match configured_tool(git).await? {
            Some(name) => DiffToolName::new(name)?,
            None => {
                return Err(GitError::new(
                    GitErrorKind::Unsupported,
                    "no diff tool is configured (diff.tool)",
                ));
            }
        },
    };
    let cmd = git
        .read("difftool")
        .args(["--no-prompt", "--no-trust-exit-code", "--find-renames"])
        .arg(format!("--tool={tool}"));
    let cmd = match target {
        DiffTarget::Unstaged => cmd,
        DiffTarget::Staged => cmd.arg("--cached"),
        DiffTarget::Worktree { revision } => cmd.rev(revision.peeled()),
        DiffTarget::Commit { revision, parent } => {
            let commit = repo::resolve(git, revision).await?;
            let base = format!("{commit}^{}", parent.unwrap_or(1));
            let output = git
                .read("rev-parse")
                .args(["--verify", "--quiet"])
                .rev(&base)
                .output()
                .await?;
            let base = match output.success() {
                true => output.text(),
                // The first commit is compared with the empty tree.
                false if parent.is_none() => git
                    .read("hash-object")
                    .args(["-t", "tree", "--stdin"])
                    .stdin(Vec::new())
                    .run()
                    .await?
                    .text(),
                false => base,
            };
            cmd.revs([base, commit])
        }
        DiffTarget::Revisions {
            from,
            to,
            since_merge_base,
        } => {
            let to = repo::resolve(git, to).await?;
            let mut from = repo::resolve(git, from).await?;
            if *since_merge_base {
                from = git
                    .read("merge-base")
                    .revs([&from, &to])
                    .run()
                    .await?
                    .text();
            }
            cmd.revs([from, to])
        }
    };
    cmd.paths(paths).run().await?;
    Ok(())
}
