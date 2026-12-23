//! Large File Storage, through `git lfs`, which is a separate program. Call [`info`] first: every
//! other function fails with `Unsupported` when it is not installed.
//!
//! git-lfs installs and runs hooks, and reads `.lfsconfig` from the repository (which it limits to
//! harmless settings).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, GitErrorKind, Result},
    path::RepoPath,
    repo::{self, Head},
    runner::{Cmd, CommandMode, Git},
    text,
    validate::{BranchName, RemoteName, no_nul},
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LfsInfo {
    pub installed: bool,
    /// Such as `git-lfs/3.4.0 (...)`.
    pub version: Option<String>,
    /// Whether the filters are configured, so that checkouts fetch the files.
    pub is_configured: bool,
}

pub async fn info(git: &Git) -> Result<LfsInfo> {
    if !git.has_subcommand("lfs").await? {
        return Ok(LfsInfo {
            installed: false,
            version: None,
            is_configured: false,
        });
    }
    let version = git.read("lfs").arg("version").run().await?.text();
    let filter = git
        .read("config")
        .args(["--get-regexp", "^filter\\.lfs\\.(process|smudge)$"])
        .ok_codes(&[0, 1])
        .run()
        .await?;
    Ok(LfsInfo {
        installed: true,
        version: Some(version),
        is_configured: filter.success(),
    })
}

async fn lfs(git: &Git, mode: CommandMode, action: &str) -> Result<Cmd> {
    if !git.has_subcommand("lfs").await? {
        return Err(GitError::new(
            GitErrorKind::Unsupported,
            "git-lfs is not installed",
        ));
    }
    let cmd = match mode {
        CommandMode::Read => git.read("lfs"),
        CommandMode::Write => git.write("lfs"),
    };
    Ok(cmd.arg(action))
}

/// Installs the filters and hooks: in this repository only with `local`, otherwise for the user.
pub async fn install(git: &Git, local: bool) -> Result<()> {
    lfs(git, CommandMode::Write, "install")
        .await?
        .arg_if(local, "--local")
        .run()
        .await?;
    Ok(())
}

pub async fn uninstall(git: &Git, local: bool) -> Result<()> {
    lfs(git, CommandMode::Write, "uninstall")
        .await?
        .arg_if(local, "--local")
        .run()
        .await?;
    Ok(())
}

/// A pattern of `.gitattributes` handled by LFS.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LfsPattern {
    /// As written, so with `[[:space:]]` for spaces.
    pub pattern: String,
    /// The attributes file declaring it.
    pub source: String,
    pub is_lockable: bool,
    /// Excluded from LFS rather than handled by it.
    pub is_excluded: bool,
}

pub async fn patterns(git: &Git) -> Result<Vec<LfsPattern>> {
    let output = lfs(git, CommandMode::Read, "track").await?.run().await?;
    let mut excluded = false;
    let mut found = Vec::new();
    for line in text::lossy(&output.stdout).lines() {
        // Written by Git LFS, not by git.
        if line.starts_with("Listing excluded") {
            excluded = true;
        }
        // `    <pattern>[ [lockable]] (<file>)`
        let Some((pattern, source)) = line
            .strip_prefix("    ")
            .and_then(|line| line.strip_suffix(')'))
            .and_then(|line| line.rsplit_once(" ("))
        else {
            continue;
        };
        let lockable = pattern.strip_suffix(" [lockable]");
        found.push(LfsPattern {
            pattern: lockable.unwrap_or(pattern).to_owned(),
            source: source.to_owned(),
            is_lockable: lockable.is_some(),
            is_excluded: excluded,
        });
    }
    Ok(found)
}

fn checked_patterns(patterns: &[String]) -> Result<&[String]> {
    for pattern in patterns {
        if no_nul("a pattern", pattern)?.is_empty() || pattern.contains(['\n', '\r']) {
            return Err(GitError::invalid("a pattern cannot be empty or multiline"));
        }
    }
    Ok(patterns)
}

/// Makes LFS handle the files matching the patterns, by editing `.gitattributes`. Files already
/// committed stay as they are until [`migrate`] or a new commit of them.
pub async fn track(git: &Git, patterns: &[String], lockable: bool) -> Result<()> {
    if checked_patterns(patterns)?.is_empty() {
        return Ok(());
    }
    lfs(git, CommandMode::Write, "track")
        .await?
        .arg_if(lockable, "--lockable")
        .arg("--")
        .args(patterns)
        .run()
        .await?;
    Ok(())
}

pub async fn untrack(git: &Git, patterns: &[String]) -> Result<()> {
    if checked_patterns(patterns)?.is_empty() {
        return Ok(());
    }
    lfs(git, CommandMode::Write, "untrack")
        .await?
        .arg("--")
        .args(patterns)
        .run()
        .await?;
    Ok(())
}

fn from_json<T: for<'de> Deserialize<'de>>(what: &str, bytes: &[u8]) -> Result<T> {
    serde_json::from_slice(bytes).map_err(|error| GitError::parse(what, error))
}

/// A file stored by LFS in the current checkout.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LfsFile {
    pub path: RepoPath,
    pub size: u64,
    pub oid: String,
    /// Whether the content is in the local store.
    pub is_downloaded: bool,
    /// Whether the worktree has the content rather than the pointer.
    pub is_checked_out: bool,
}

pub async fn files(git: &Git) -> Result<Vec<LfsFile>> {
    #[derive(Deserialize)]
    struct Listed {
        files: Option<Vec<Entry>>,
    }
    #[derive(Deserialize)]
    struct Entry {
        name: String,
        size: u64,
        oid: String,
        #[serde(default)]
        downloaded: bool,
        #[serde(default)]
        checkout: bool,
    }
    let output = lfs(git, CommandMode::Read, "ls-files")
        .await?
        .arg("--json")
        .run()
        .await?;
    let listed: Listed = from_json("LFS files", &output.stdout)?;
    Ok(listed
        .files
        .unwrap_or_default()
        .into_iter()
        .map(|entry| LfsFile {
            path: RepoPath::from_git(entry.name),
            size: entry.size,
            oid: entry.oid,
            is_downloaded: entry.downloaded,
            is_checked_out: entry.checkout,
        })
        .collect())
}

/// An LFS file with a change, staged or not.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LfsChange {
    pub path: RepoPath,
    /// The letter of git: `A`, `M`, `D`, `R`...
    pub status: String,
}

pub async fn status(git: &Git) -> Result<Vec<LfsChange>> {
    #[derive(Deserialize)]
    struct Report {
        files: BTreeMap<String, Entry>,
    }
    #[derive(Deserialize)]
    struct Entry {
        #[serde(default)]
        status: String,
    }
    // git-lfs runs `update-index --refresh`, which locks the index it is given.
    let (git, _index) = git.with_index_copy().await?;
    let output = lfs(&git, CommandMode::Read, "status")
        .await?
        .arg("--json")
        .run()
        .await?;
    let report: Report = from_json("the LFS status", &output.stdout)?;
    Ok(report
        .files
        .into_iter()
        .map(|(path, entry)| LfsChange {
            path: RepoPath::from_git(path),
            status: entry.status,
        })
        .collect())
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct LfsTransferOptions {
    /// The one of the current branch if not given.
    pub remote: Option<RemoteName>,
    /// Only this branch.
    pub branch: Option<BranchName>,
    /// The files of all commits, not only of the current ones.
    #[ts(as = "Option<_>", optional)]
    pub all: bool,
}

/// The remote of the current branch, `origin` if it has none.
async fn current_remote(git: &Git) -> Result<String> {
    if let Head::Branch { branch, .. } = repo::head(git).await? {
        let output = git
            .read("config")
            .arg("--get")
            .arg(format!("branch.{branch}.remote"))
            .ok_codes(&[0, 1])
            .run()
            .await?;
        if output.success() {
            return Ok(RemoteName::new(output.text())?.to_string());
        }
    }
    Ok("origin".to_owned())
}

async fn transfer(git: &Git, action: &str, options: &LfsTransferOptions) -> Result<Cmd> {
    let mut remote = options.remote.as_ref().map(RemoteName::to_string);
    // `push` needs the remote, and a branch can only follow one.
    if remote.is_none() && (action == "push" || options.branch.is_some()) {
        remote = Some(current_remote(git).await?);
    }
    let cmd = lfs(git, CommandMode::Write, action)
        .await?
        // Without a terminal, git-lfs stays silent unless asked.
        .env("GIT_LFS_FORCE_PROGRESS", "1")
        .implicit_progress()
        .arg_if(options.all, "--all");
    Ok(cmd
        .revs(remote)
        .revs(options.branch.as_ref().map(BranchName::as_str)))
}

/// Downloads files into the local store.
pub async fn fetch(git: &Git, options: &LfsTransferOptions) -> Result<()> {
    transfer(git, "fetch", options).await?.run().await?;
    Ok(())
}

/// Downloads the files of the current checkout and puts them in the worktree.
pub async fn pull(git: &Git, remote: Option<&RemoteName>) -> Result<()> {
    let options = LfsTransferOptions {
        remote: remote.cloned(),
        ..LfsTransferOptions::default()
    };
    transfer(git, "pull", &options).await?.run().await?;
    Ok(())
}

/// Uploads the files that the pushed commits need. A normal push already does it.
pub async fn push(git: &Git, options: &LfsTransferOptions) -> Result<()> {
    let mut options = options.clone();
    if options.branch.is_none() && !options.all {
        // `push` needs to know what to send.
        if let Head::Branch { branch, .. } = repo::head(git).await? {
            options.branch = Some(BranchName::new(branch)?);
        }
    }
    transfer(git, "push", &options).await?.run().await?;
    Ok(())
}

/// A file locked on the server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LfsLock {
    pub id: String,
    pub path: RepoPath,
    pub owner: Option<String>,
    /// As the server gives it, in RFC 3339.
    pub locked_at: String,
}

/// Asks the server for the locks. Needs a server that implements the locking API.
pub async fn locks(git: &Git, remote: Option<&RemoteName>) -> Result<Vec<LfsLock>> {
    #[derive(Deserialize)]
    struct Entry {
        id: String,
        path: String,
        owner: Option<Owner>,
        #[serde(default)]
        locked_at: String,
    }
    #[derive(Deserialize)]
    struct Owner {
        name: String,
    }
    let output = lfs(git, CommandMode::Read, "locks")
        .await?
        .arg("--json")
        .opt("--remote=", remote)
        .run()
        .await?;
    let entries: Vec<Entry> = from_json("LFS locks", &output.stdout)?;
    Ok(entries
        .into_iter()
        .map(|entry| LfsLock {
            id: entry.id,
            path: RepoPath::from_git(entry.path),
            owner: entry.owner.map(|owner| owner.name),
            locked_at: entry.locked_at,
        })
        .collect())
}

pub async fn lock(git: &Git, path: &RepoPath, remote: Option<&RemoteName>) -> Result<()> {
    lfs(git, CommandMode::Write, "lock")
        .await?
        .opt("--remote=", remote)
        .arg("--")
        .arg(path.to_os_string()?)
        .run()
        .await?;
    Ok(())
}

/// Releases a lock. `force` releases the lock of someone else.
pub async fn unlock(
    git: &Git,
    path: &RepoPath,
    remote: Option<&RemoteName>,
    force: bool,
) -> Result<()> {
    lfs(git, CommandMode::Write, "unlock")
        .await?
        .opt("--remote=", remote)
        .arg_if(force, "--force")
        .arg("--")
        .arg(path.to_os_string()?)
        .run()
        .await?;
    Ok(())
}

/// Deletes old files from the local store and returns the report of git-lfs.
///
/// **Destructive** without `dry_run`: restore points do not cover the store. `verify_remote` checks
/// that the server has each file first.
pub async fn prune(git: &Git, dry_run: bool, verify_remote: bool) -> Result<String> {
    let output = lfs(git, CommandMode::Write, "prune")
        .await?
        .arg_if(dry_run, "--dry-run")
        .arg_if(verify_remote, "--verify-remote")
        .arg_if(dry_run, "--verbose")
        .run()
        .await?;
    Ok(output.text())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum LfsMigration {
    /// Only reports the sizes of the files by extension.
    Info,
    /// Rewrites history to move files into LFS.
    Import,
    /// Rewrites history to move files back into git.
    Export,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct LfsMigrateOptions {
    /// Patterns of files, without commas. Required to export.
    #[ts(as = "Option<_>", optional)]
    pub include: Vec<String>,
    #[ts(as = "Option<_>", optional)]
    pub exclude: Vec<String>,
    /// All local and remote branches, rather than the unpushed commits of the current one.
    #[ts(as = "Option<_>", optional)]
    pub everything: bool,
    /// Only these branches.
    #[ts(as = "Option<_>", optional)]
    pub branches: Vec<BranchName>,
}

/// Returns the report of `git lfs migrate`.
///
/// **Destructive** except for [`LfsMigration::Info`]: commits are rewritten.
pub async fn migrate(
    git: &Git,
    migration: LfsMigration,
    options: &LfsMigrateOptions,
) -> Result<String> {
    let list = |option: &str, patterns: &[String]| -> Result<Option<String>> {
        if checked_patterns(patterns)?
            .iter()
            .any(|pattern| pattern.contains(','))
        {
            return Err(GitError::invalid("a pattern cannot contain ','"));
        }
        Ok((!patterns.is_empty()).then(|| format!("{option}={}", patterns.join(","))))
    };
    let (mode, action) = match migration {
        LfsMigration::Info => (CommandMode::Read, "info"),
        LfsMigration::Import => (CommandMode::Write, "import"),
        LfsMigration::Export => (CommandMode::Write, "export"),
    };
    // `--everything` of git-lfs rewrites the restore points of the application too: name the
    // refs instead.
    let every_ref = if options.everything {
        let output = git
            .read("for-each-ref")
            .args(["--format=--include-ref=%(refname)"])
            .args(["refs/heads/", "refs/tags/", "refs/remotes/"])
            .run()
            .await?;
        output.text().lines().map(str::to_owned).collect()
    } else {
        Vec::new()
    };
    let cmd = lfs(git, mode, "migrate")
        .await?
        .arg(action)
        .args(list("--include", &options.include)?)
        .args(list("--exclude", &options.exclude)?)
        .args(every_ref)
        .args(
            options
                .branches
                .iter()
                .map(|branch| format!("--include-ref={}", branch.full_ref())),
        )
        // Works with what was fetched, without reaching the network. git-lfs asks before
        // overwriting local changes, and without a terminal the answer is no.
        .arg_if(migration != LfsMigration::Info, "--skip-fetch");
    Ok(cmd.run().await?.text())
}
