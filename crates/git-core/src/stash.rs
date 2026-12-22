//! Stashes.
//!
//! The position of a stash changes when others are added or dropped, so functions take a
//! [`StashRef`] with the commit id, and never act on another stash than that one.
//!
//! **Destructive**: [`drop_stash`], [`clear`], and [`apply`], [`pop`] and [`branch`], which change
//! the worktree. The caller takes a restore point first (the ids of dropped stashes are returned).

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    diff::{self, DiffOptions, DiffTarget, FileChange},
    error::{GitError, GitErrorKind, Result},
    file_ops::unmerged_paths,
    parse::Fields,
    path::RepoPath,
    repo,
    runner::{Feature, Git},
    status::{StatusOptions, status},
    text,
    validate::{BranchName, FullRefName, Revision, no_nul},
};

/// Designates one stash.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StashRef {
    /// Position when listed, 0 for the most recent.
    pub index: u32,
    /// Id of the stash commit.
    pub oid: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StashEntry {
    pub index: u32,
    pub oid: String,
    /// As git shows it, such as `On main: my message`.
    pub message: String,
    /// The branch it was made on, when the message tells.
    pub branch: Option<String>,
    /// The commit that was checked out.
    pub base: String,
    /// Seconds since the Unix epoch.
    pub time: i64,
    pub has_untracked: bool,
}

impl StashEntry {
    pub fn to_ref(&self) -> StashRef {
        StashRef {
            index: self.index,
            oid: self.oid.clone(),
        }
    }
}

/// The stashes, the most recent first.
pub async fn list(git: &Git) -> Result<Vec<StashEntry>> {
    let output = git
        .read("stash")
        .args([
            "list",
            "-z",
            "--encoding=UTF-8",
            "--format=%H%x00%P%x00%ct%x00%gs",
        ])
        .run()
        .await?;
    let mut fields = Fields::new("the stashes", output.nul_fields());
    let mut entries = Vec::new();
    while let Some(oid) = fields.maybe_next() {
        let oid = text::lossy(oid);
        let parents = fields.next_str()?;
        let time = fields.next_str()?.parse().unwrap_or(0);
        let message = text::lossy(fields.next()?);
        entries.push(StashEntry {
            index: entries.len() as u32,
            oid,
            branch: branch_of(&message),
            base: parents.split(' ').next().unwrap_or_default().to_owned(),
            has_untracked: parents.split(' ').count() > 2,
            message,
            time,
        });
    }
    Ok(entries)
}

/// `WIP on <branch>: ...` or `On <branch>: ...`. Git records the branch nowhere else, and never
/// translates this.
fn branch_of(message: &str) -> Option<String> {
    let rest = message
        .strip_prefix("WIP on ")
        .or_else(|| message.strip_prefix("On "))?;
    let (branch, _) = rest.split_once(':')?;
    (branch != "(no branch)").then(|| branch.to_owned())
}

/// Finds a stash again. The one with this id, at its position if it did not move.
async fn find(git: &Git, stash: &StashRef) -> Result<StashEntry> {
    let mut entries = list(git).await?;
    let position = entries
        .get(stash.index as usize)
        .filter(|entry| entry.oid == stash.oid)
        .map(|_| stash.index as usize)
        .or_else(|| entries.iter().position(|entry| entry.oid == stash.oid));
    match position {
        Some(position) => Ok(entries.swap_remove(position)),
        None => Err(GitError::new(
            GitErrorKind::RevisionNotFound,
            "this stash does not exist any more",
        )),
    }
}

fn selector(index: u32) -> String {
    format!("stash@{{{index}}}")
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct StashPushOptions {
    pub message: Option<String>,
    /// Only these files. All of them if not given; nothing if empty.
    pub paths: Option<Vec<RepoPath>>,
    #[ts(as = "Option<_>", optional)]
    pub include_untracked: bool,
    /// Also the ignored files.
    #[ts(as = "Option<_>", optional)]
    pub include_ignored: bool,
    /// Leaves what is staged in the index and the worktree.
    #[ts(as = "Option<_>", optional)]
    pub keep_index: bool,
    /// Only what is staged.
    #[ts(as = "Option<_>", optional)]
    pub staged_only: bool,
}

/// Puts local changes aside. Returns `None` if there was nothing to stash.
pub async fn push(git: &Git, options: &StashPushOptions) -> Result<Option<StashRef>> {
    if options.paths.as_ref().is_some_and(Vec::is_empty) {
        return Ok(None);
    }
    let message = match &options.message {
        Some(message) => Some(no_nul("the message", message)?),
        None => None,
    };
    let before = top(git).await?;
    let command = git
        .write("stash")
        .args(["push", "--quiet"])
        .arg_if(options.include_untracked, "--include-untracked")
        .arg_if(options.include_ignored, "--all")
        .arg_if(options.keep_index, "--keep-index")
        .arg_if(options.staged_only, "--staged")
        .opt("--message=", message);
    let command = match &options.paths {
        Some(paths) => command.paths_from_stdin(paths),
        None => command,
    };
    command.run().await?;
    let after = top(git).await?;
    Ok(after
        .filter(|oid| before.as_ref() != Some(oid))
        .map(|oid| StashRef { index: 0, oid }))
}

async fn top(git: &Git) -> Result<Option<String>> {
    repo::try_resolve(git, &Revision::new("refs/stash")?).await
}

/// What a stash contains. Each file can be read with [`diff::file`]: tracked ones from `base` to
/// `oid`, staged ones from `base` to `index`, untracked ones as the commit `untracked_commit`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StashDetail {
    pub entry: StashEntry,
    /// The commit holding what was staged.
    pub index_commit: String,
    pub untracked_commit: Option<String>,
    /// Tracked files, compared with the base.
    pub files: Vec<FileChange>,
    /// The part that was staged.
    pub staged: Vec<FileChange>,
    pub untracked: Vec<FileChange>,
}

pub async fn show(git: &Git, stash: &StashRef, options: &DiffOptions) -> Result<StashDetail> {
    let entry = find(git, stash).await?;
    let parent = async |number: u32| {
        repo::try_resolve(git, &Revision::new(format!("{}^{number}", entry.oid))?).await
    };
    let index_commit = parent(2)
        .await?
        .ok_or_else(|| GitError::parse("a stash", "it has no index commit"))?;
    let untracked_commit = if entry.has_untracked {
        parent(3).await?
    } else {
        None
    };
    let against_base = async |to: &str| {
        let target = DiffTarget::Revisions {
            from: Revision::new(entry.base.as_str())?,
            to: Revision::new(to)?,
            since_merge_base: false,
        };
        diff::files(git, &target, options).await
    };
    let files = against_base(&entry.oid).await?;
    let staged = against_base(&index_commit).await?;
    let untracked = match &untracked_commit {
        Some(commit) => {
            let target = DiffTarget::Commit {
                revision: Revision::new(commit.as_str())?,
                parent: None,
            };
            diff::files(git, &target, options).await?
        }
        None => Vec::new(),
    };
    Ok(StashDetail {
        entry,
        index_commit,
        untracked_commit,
        files,
        staged,
        untracked,
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum StashApplyOutcome {
    Applied,
    /// The changes are in the worktree with conflicts to resolve. The stash is kept.
    Conflicts {
        files: Vec<RepoPath>,
    },
    /// Local files are in the way. Nothing changed, and the stash is kept.
    Blocked {
        files: Vec<RepoPath>,
    },
}

/// Applies a stash and keeps it. With `restore_index`, what was staged is staged again.
/// **Destructive**: it changes the worktree.
pub async fn apply(git: &Git, stash: &StashRef, restore_index: bool) -> Result<StashApplyOutcome> {
    let entry = find(git, stash).await?;
    let command = git
        .write("stash")
        .args(["apply", "--quiet"])
        .arg_if(restore_index, "--index")
        .rev(&entry.oid);
    run_apply(git, command, &entry).await
}

/// Applies a stash, then drops it if that succeeded without conflict. **Destructive.**
pub async fn pop(git: &Git, stash: &StashRef, restore_index: bool) -> Result<StashApplyOutcome> {
    let outcome = apply(git, stash, restore_index).await?;
    if outcome == StashApplyOutcome::Applied {
        drop_stash(git, stash).await?;
    }
    Ok(outcome)
}

/// Creates a branch where the stash was made, applies it there and drops it. **Destructive.**
pub async fn branch(git: &Git, name: &BranchName, stash: &StashRef) -> Result<StashApplyOutcome> {
    let entry = find(git, stash).await?;
    let command = git
        .write("stash")
        .args(["branch"])
        .rev(name)
        .rev(selector(entry.index));
    run_apply(git, command, &entry).await
}

async fn run_apply(
    git: &Git,
    command: crate::runner::Cmd,
    entry: &StashEntry,
) -> Result<StashApplyOutcome> {
    // Checked here, so that conflicts found afterwards are known to be new.
    if !unmerged_paths(git).await?.is_empty() {
        return Err(GitError::new(
            GitErrorKind::UnmergedFiles,
            "resolve the current conflicts first",
        ));
    }
    // Git applies what it can around a file in the way, so look first.
    let detail = show(git, &entry.to_ref(), &DiffOptions::default()).await?;
    let mut untracked = Vec::new();
    let mut in_the_way = Vec::new();
    for change in &detail.untracked {
        let file = change.path.under(git.cwd())?;
        if file.symlink_metadata().is_ok() {
            in_the_way.push(change.path.clone());
        } else {
            let missing: Vec<_> = file
                .ancestors()
                .skip(1)
                .take_while(|parent| !parent.exists())
                .map(std::path::Path::to_owned)
                .collect();
            untracked.push((file, missing));
        }
    }
    if !in_the_way.is_empty() {
        return Ok(StashApplyOutcome::Blocked { files: in_the_way });
    }

    let error = match command.run().await {
        Ok(_) => return Ok(StashApplyOutcome::Applied),
        Err(error) => error,
    };
    let conflicts = unmerged_paths(git).await?;
    if !conflicts.is_empty() {
        return Ok(StashApplyOutcome::Conflicts { files: conflicts });
    }
    if !error.is(GitErrorKind::DirtyWorktree) {
        return Err(error);
    }
    // Recent versions restore the untracked files even so. They did not exist: take them back.
    for (file, missing_parents) in untracked {
        if std::fs::remove_file(file).is_ok() {
            for parent in missing_parents {
                if std::fs::remove_dir(parent).is_err() {
                    break;
                }
            }
        }
    }
    let local = status(git, &StatusOptions::default()).await?;
    let files: Vec<RepoPath> = local
        .files
        .into_iter()
        .filter(|file| detail.files.iter().any(|change| change.path == file.path))
        .map(|file| file.path)
        .collect();
    if files.is_empty() {
        return Err(error);
    }
    Ok(StashApplyOutcome::Blocked { files })
}

/// Deletes a stash. **Destructive.**
pub async fn drop_stash(git: &Git, stash: &StashRef) -> Result<()> {
    let entry = find(git, stash).await?;
    let output = git
        .write("stash")
        .arg("drop")
        .rev(selector(entry.index))
        .run()
        .await?;
    // Another program may have changed the list in between: put back what it must not have lost.
    // `Dropped stash@{0} (<id>)`: only the parentheses matter.
    let said = text::lossy(&output.stdout);
    if !said.contains(&entry.oid)
        && let Some(dropped) = said
            .rsplit_once('(')
            .and_then(|(_, rest)| rest.split_once(')'))
            .map(|(oid, _)| oid.to_owned())
    {
        git.write("stash")
            .args(["store", "--message=Restored stash"])
            .rev(dropped)
            .run()
            .await?;
        return Err(GitError::new(
            GitErrorKind::StaleDiff,
            "the stash list changed, nothing was dropped",
        ));
    }
    Ok(())
}

/// Deletes all stashes and returns what they were. **Destructive.**
pub async fn clear(git: &Git) -> Result<Vec<StashEntry>> {
    let entries = list(git).await?;
    git.write("stash").arg("clear").run().await?;
    Ok(entries)
}

/// Changes the message of a stash. It becomes the most recent one. The new entry is stored before
/// the old one is dropped, so the content cannot be lost.
pub async fn rename(git: &Git, stash: &StashRef, message: &str) -> Result<StashRef> {
    no_nul("the message", message)?;
    let entry = find(git, stash).await?;
    let message = match &entry.branch {
        Some(branch) => format!("On {branch}: {message}"),
        None => message.to_owned(),
    };
    // Storing the same commit again would not add an entry if it is the most recent one, so make
    // a copy with the new message and the same content, parents, author and dates.
    let raw = git
        .read("show")
        .args([
            "--no-patch",
            "--encoding=UTF-8",
            "--format=%T%x00%P%x00%an%x00%ae%x00%ad%x00%cd",
            "--date=raw",
        ])
        .rev(&entry.oid)
        .run()
        .await?
        .text();
    let parts: Vec<&str> = raw.split('\0').collect();
    let [tree, parents, author, email, author_date, commit_date] = parts[..] else {
        return Err(GitError::parse("a stash", &raw));
    };
    let mut command = git
        .write("commit-tree")
        .env("GIT_AUTHOR_NAME", author)
        .env("GIT_AUTHOR_EMAIL", email)
        .env("GIT_AUTHOR_DATE", author_date)
        .env("GIT_COMMITTER_DATE", commit_date);
    for parent in parents.split(' ') {
        command = command.args(["-p", parent]);
    }
    let oid = command
        .args(["-F", "-"])
        .stdin(message.clone())
        .rev(tree)
        .run()
        .await?
        .text();
    if oid == entry.oid {
        return Ok(entry.to_ref());
    }
    git.write("stash")
        .arg("store")
        .arg(format!("--message={message}"))
        .rev(&oid)
        .run()
        .await?;
    drop_stash(
        git,
        &StashRef {
            index: entry.index + 1,
            oid: entry.oid,
        },
    )
    .await?;
    Ok(StashRef { index: 0, oid })
}

/// Writes stashes (all of them if none is given) as commits under a ref, which can be pushed and
/// fetched. Needs git 2.51.
pub async fn export(git: &Git, stashes: &[StashRef], to: &FullRefName) -> Result<()> {
    git.require(Feature::StashExport)?;
    let mut selectors = Vec::with_capacity(stashes.len());
    for stash in stashes {
        selectors.push(selector(find(git, stash).await?.index));
    }
    git.write("stash")
        .arg("export")
        .arg(format!("--to-ref={to}"))
        .revs(selectors)
        .run()
        .await?;
    Ok(())
}

/// Adds the stashes of an export to the list. Needs git 2.51.
pub async fn import(git: &Git, from: &Revision) -> Result<()> {
    git.require(Feature::StashExport)?;
    let oid = repo::resolve(git, from).await?;
    git.write("stash").arg("import").rev(oid).run().await?;
    Ok(())
}
