//! Configuring remotes. Listing them is [`crate::refs::remotes`]; exchanging commits with them is
//! [`crate::sync`].
//!
//! **Destructive**: [`remove_remote`] and [`prune`] delete remote-tracking branches, and
//! [`remove_remote`] the upstream of the local ones. The caller takes a restore point first.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, GitErrorKind, Result},
    refs,
    runner::Git,
    validate::{BranchName, RemoteName, RemoteUrl, checked_string},
};

checked_string!(
    /// A refspec, such as `+refs/heads/*:refs/remotes/origin/*` or `^refs/heads/tmp/*`.
    Refspec,
    "refspec",
    |refspec| {
        if refspec.is_empty() {
            return Err("it is empty");
        }
        if refspec.starts_with('-') {
            return Err("it cannot start with '-'");
        }
        if refspec.chars().any(|c| c.is_ascii_control() || c == ' ') {
            return Err("it cannot contain spaces or control characters");
        }
        Ok(())
    }
);

/// Keeps the restore points out of what is fetched or pruned, whatever the refspecs of the remote.
pub(crate) const EXCLUDE_JSI: &str = "^refs/jsi-git/*";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum RemoteMirror {
    /// Fetches all refs as they are, for a bare repository.
    Fetch,
    /// Makes plain `git push` mirror this repository.
    Push,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct AddRemoteOptions {
    /// Fetches right away.
    #[ts(as = "Option<_>", optional)]
    pub fetch: bool,
    /// Whether to fetch all tags or none. Those of the fetched commits if not given.
    pub tags: Option<bool>,
    /// Only follows these branches.
    #[ts(as = "Option<_>", optional)]
    pub branches: Vec<BranchName>,
    pub mirror: Option<RemoteMirror>,
}

pub async fn add_remote(
    git: &Git,
    name: &RemoteName,
    url: &RemoteUrl,
    options: &AddRemoteOptions,
) -> Result<()> {
    let mut command = git
        .write("remote")
        .arg("add")
        .arg_if(options.fetch, "--fetch")
        .arg_if(options.tags == Some(true), "--tags")
        .arg_if(options.tags == Some(false), "--no-tags")
        .opt(
            "--mirror=",
            options.mirror.map(|mirror| match mirror {
                RemoteMirror::Fetch => "fetch",
                RemoteMirror::Push => "push",
            }),
        );
    for branch in &options.branches {
        command = command.arg(format!("--track={branch}"));
    }
    command.rev(name).rev(url).run().await?;
    Ok(())
}

/// Renames a remote, its tracking branches and the upstreams that use it.
pub async fn rename_remote(git: &Git, from: &RemoteName, to: &RemoteName) -> Result<()> {
    git.write("remote")
        .arg("rename")
        .rev(from)
        .rev(to)
        .run()
        .await?;
    Ok(())
}

/// **Destructive.**
pub async fn remove_remote(git: &Git, name: &RemoteName) -> Result<()> {
    git.write("remote").arg("remove").rev(name).run().await?;
    Ok(())
}

/// A handle whose fetches leave `refs/jsi-git/` alone, even with a refspec such as `+refs/*:refs/*`.
pub(crate) async fn excluding_restore_points(git: &Git) -> Result<Git> {
    let mut excluding = git.clone();
    for remote in refs::remotes(git).await? {
        // Alone, a negative refspec would change what a remote without refspecs fetches.
        if !remote.fetch_refspecs.is_empty() {
            let key = format!("remote.{}.fetch", remote.name);
            excluding = excluding.with_config(&key, EXCLUDE_JSI);
        }
    }
    Ok(excluding)
}

async fn require_remote(git: &Git, name: &RemoteName) -> Result<()> {
    if refs::remotes(git)
        .await?
        .iter()
        .any(|remote| remote.name == name.as_str())
    {
        return Ok(());
    }
    Err(GitError::new(
        GitErrorKind::RemoteNotFound,
        format!("there is no remote named '{name}'"),
    ))
}

/// Replaces all values of `remote.<name>.<variable>` in the configuration of the repository.
async fn set_values<A: AsRef<str>>(
    git: &Git,
    name: &RemoteName,
    variable: &str,
    values: &[A],
) -> Result<()> {
    let key = format!("remote.{name}.{variable}");
    git.write("config")
        .args(["--local", "--unset-all"])
        .arg(&key)
        .ok_codes(&[0, 5]) // 5: not set
        .run()
        .await?;
    for value in values {
        git.write("config")
            .args(["--local", "--add"])
            .arg(&key)
            .arg(value.as_ref())
            .run()
            .await?;
    }
    Ok(())
}

/// The addresses to fetch from: git uses the first one.
pub async fn set_fetch_urls(git: &Git, name: &RemoteName, urls: &[RemoteUrl]) -> Result<()> {
    require_remote(git, name).await?;
    if urls.is_empty() {
        return Err(GitError::invalid("a remote needs an address"));
    }
    let urls: Vec<&str> = urls.iter().map(RemoteUrl::as_str).collect();
    set_values(git, name, "url", &urls).await
}

/// The addresses to push to, all of them. Those to fetch from if empty.
pub async fn set_push_urls(git: &Git, name: &RemoteName, urls: &[RemoteUrl]) -> Result<()> {
    require_remote(git, name).await?;
    let urls: Vec<&str> = urls.iter().map(RemoteUrl::as_str).collect();
    set_values(git, name, "pushurl", &urls).await
}

pub async fn set_fetch_refspecs(git: &Git, name: &RemoteName, refspecs: &[Refspec]) -> Result<()> {
    require_remote(git, name).await?;
    let refspecs: Vec<&str> = refspecs.iter().map(Refspec::as_str).collect();
    set_values(git, name, "fetch", &refspecs).await
}

/// The refspecs of a plain `git push`, which the application does not use.
pub async fn set_push_refspecs(git: &Git, name: &RemoteName, refspecs: &[Refspec]) -> Result<()> {
    require_remote(git, name).await?;
    let refspecs: Vec<&str> = refspecs.iter().map(Refspec::as_str).collect();
    set_values(git, name, "push", &refspecs).await
}

/// Deletes the remote-tracking refs whose branch is gone, and returns their short names. With
/// `dry_run`, only lists them. **Destructive** otherwise.
pub async fn prune(git: &Git, name: &RemoteName, dry_run: bool) -> Result<Vec<String>> {
    let git = excluding_restore_points(git).await?;
    let command = if dry_run {
        git.read("remote")
    } else {
        git.write("remote")
    };
    let output = command
        .arg("prune")
        .arg_if(dry_run, "--dry-run")
        .rev(name)
        .run()
        .await?;
    // ` * [would prune] origin/x` or ` * [pruned] origin/x`, whatever the words. There is no other
    // way to know what `--dry-run` found.
    Ok(output
        .text()
        .lines()
        .filter_map(|line| line.trim_start().strip_prefix("* ["))
        .filter_map(|line| line.split_once("] "))
        .map(|(_, name)| name.to_owned())
        .collect())
}

/// Which branch of a remote is the default one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum RemoteHead {
    /// Asks the remote.
    Auto,
    Delete,
    Branch {
        name: BranchName,
    },
}

pub async fn set_head(git: &Git, name: &RemoteName, head: &RemoteHead) -> Result<()> {
    let command = git.write("remote").arg("set-head").rev(name);
    match head {
        RemoteHead::Auto => command.arg("--auto"),
        RemoteHead::Delete => command.arg("--delete"),
        RemoteHead::Branch { name } => command.rev(name),
    }
    .run()
    .await?;
    Ok(())
}
