//! How an operation that creates commits ended: merge, rebase, cherry-pick, revert.
//!
//! Stopping on a conflict is a normal answer of these operations, so it is a result. An error means
//! that the operation did not start, or that a request to continue it was refused.

use std::path::Path;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    conflict,
    error::{GitError, GitErrorKind, Result},
    message::read_state,
    path::RepoPath,
    repo::{self, OperationKind},
    runner::{Cmd, Git, Output},
    validate::Revision,
};

/// Why an operation waits for the user.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum StopReason {
    /// Files are in conflict. If there are none left, they are all resolved: continue.
    Conflicts,
    /// The commit brings no change here. Skip it, or continue with
    /// [`ContinueOptions::allow_empty`].
    EmptyCommit,
    /// As asked by an `edit` step: amend the last commit or add others, then continue.
    Edit,
    /// As asked by a `break` step.
    Break,
    /// The command of an `exec` step failed, or left changes behind.
    ExecFailed,
    /// The changes are ready, but git could not commit them: a hook refused, signing failed...
    CommitRefused,
    /// The next step cannot start, usually because untracked or modified files are in its way.
    Blocked,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum OperationOutcome {
    /// There was nothing to do.
    UpToDate,
    Completed {
        /// The commit HEAD is now at.
        head: String,
    },
    /// The result is in the index and the worktree, for the user to commit, as requested.
    /// [`crate::commit::prepared_message`] gives the message git proposes.
    ReadyToCommit,
    /// The operation is in progress and waits for the user.
    Stopped {
        reason: StopReason,
        /// The commit being applied, if any.
        commit: Option<String>,
        conflicts: Vec<RepoPath>,
    },
}

/// The end of an operation that creates commits.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OperationResult {
    pub outcome: OperationOutcome,
    /// What git and the hooks printed, for the details.
    pub output: String,
    /// The operation is over, but the uncommitted changes that were set aside could not be put back.
    /// They are the last entry of the stash, and files can be in conflict because of them.
    pub autostash_conflict: bool,
}

/// How to continue an operation that stopped.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct ContinueOptions {
    /// Replaces the message of the commit being applied.
    pub message: Option<String>,
    /// Creates the commit even if it changes nothing. Otherwise it is an error, or the commit is
    /// skipped by a rebase.
    #[ts(as = "Option<_>", optional)]
    pub allow_empty: bool,
    /// Skips the hooks that can refuse the commit.
    #[ts(as = "Option<_>", optional)]
    pub no_verify: bool,
}

/// Tells whether git left in the stash the uncommitted changes it had set aside, for want of being
/// able to put them back. The stash tells it: the sentences about it change, and so does the exit
/// code, which is a failure since git 2.98.
pub(crate) struct AutostashWatch {
    head: Option<String>,
    top: Option<String>,
    /// Set aside by an operation that already waits.
    pending: Option<String>,
}

impl AutostashWatch {
    /// To call before the command.
    pub async fn new(git: &Git) -> Result<Self> {
        let [head, top, merging] = Self::read(git).await?;
        let git_dir = repo::git_dir(git).await?;
        let rebasing = ["rebase-merge/autostash", "rebase-apply/autostash"]
            .iter()
            .find_map(|name| read_state(&git_dir, name));
        Ok(Self {
            head,
            top,
            pending: merging.or(rebasing.map(|oid| oid.trim().to_owned())),
        })
    }

    async fn read(git: &Git) -> Result<[Option<String>; 3]> {
        let output = git
            .read("cat-file")
            .arg("--batch-check=%(objectname)")
            .stdin("HEAD\nrefs/stash\nMERGE_AUTOSTASH\n")
            .run()
            .await?
            .text();
        // `<name> missing` for the others.
        let mut found = output
            .lines()
            .map(|line| repo::is_object_id(line).then(|| line.to_owned()));
        Ok(std::array::from_fn(|_| found.next().flatten()))
    }

    /// To call after the command. The stash holding the changes, which is the last one, if they
    /// could not be put back.
    pub async fn kept(&self, git: &Git) -> Result<Option<String>> {
        let [_, top, _] = Self::read(git).await?;
        let Some(top) = top.filter(|top| self.top.as_ref() != Some(top)) else {
            return Ok(None);
        };
        // A hook or a step of a rebase can stash too, but not from the same commit.
        let base = repo::try_resolve(git, &Revision::new(format!("{top}^1"))?).await?;
        let is_autostash =
            self.pending.as_ref() == Some(&top) || self.head.is_some() && base == self.head;
        Ok(is_autostash.then_some(top))
    }
}

/// What a finished command says, whether it succeeded or not.
pub(crate) struct Finished {
    pub output: Output,
    pub error: GitError,
    is_autostash_kept: bool,
}

impl Finished {
    /// Runs an operation that creates commits, whose exit code does not tell everything.
    pub async fn run(git: &Git, cmd: Cmd, subcommand: &str) -> Result<Self> {
        let autostash = AutostashWatch::new(git).await?;
        let line = cmd.command_line();
        let output = cmd.output().await?;
        let stdout = crate::runner::redact(&output.text());
        let error =
            GitError::from_exit(subcommand, line, output.exit_code, &stdout, &output.stderr);
        Ok(Self {
            output,
            error,
            is_autostash_kept: autostash.kept(git).await?.is_some(),
        })
    }

    fn says(&self, phrase: &str) -> bool {
        self.output.stderr.contains(phrase) || self.output.text().contains(phrase)
    }

    fn result(&self, outcome: OperationOutcome) -> OperationResult {
        let output = format!("{}\n{}", self.output.text(), self.output.stderr);
        OperationResult {
            outcome,
            output: crate::runner::redact(output.trim()),
            autostash_conflict: self.is_autostash_kept,
        }
    }
}

/// Finds out how an operation ended. `head_before` is given when starting one, to know whether there
/// was something to do.
pub(crate) async fn conclude(
    git: &Git,
    operation: OperationKind,
    head_before: Option<&str>,
    finished: Finished,
) -> Result<OperationResult> {
    let git_dir = repo::git_dir(git).await?;
    let is_in_progress = is_in_progress(git, &git_dir, operation).await?;
    let conflicts = conflict::paths(git).await?;
    let success = finished.output.success();
    let head = repo::try_resolve(git, &Revision::head()).await?;
    // The conflicts are then those of the uncommitted changes, and so can be the failure.
    let is_over = finished.is_autostash_kept
        && !is_in_progress
        && (success || head.as_deref() != head_before);

    if is_in_progress || !conflicts.is_empty() && !is_over {
        let reason = if !conflicts.is_empty() {
            StopReason::Conflicts
        } else if success && operation != OperationKind::Rebase {
            // As with `--no-commit`.
            return Ok(finished.result(OperationOutcome::ReadyToCommit));
        // From here, nothing in the repository tells the cases apart. The phrases are the same from
        // git 2.40 to 2.98, and an unknown one leads to a reason that offers the same choices.
        } else if operation == OperationKind::Merge {
            if finished.says("Automatic merge failed") || finished.says("CONFLICT (") {
                // `rerere.autoUpdate` resolved them all.
                StopReason::Conflicts
            } else {
                StopReason::CommitRefused
            }
        } else if finished.says("execution failed: ") || finished.says("execution succeeded: ") {
            StopReason::ExecFailed
        } else if finished.says("would be overwritten by") {
            StopReason::Blocked
        } else {
            let reason = stop_reason(git, &git_dir).await?;
            let is_conflict = finished.says("CONFLICT (") || finished.says("could not apply");
            if reason == StopReason::Conflicts && !is_conflict {
                StopReason::CommitRefused
            } else {
                reason
            }
        };
        return Ok(finished.result(OperationOutcome::Stopped {
            reason,
            commit: applied_commit(git, &git_dir).await?,
            conflicts,
        }));
    }

    if !success && !is_over {
        return Err(finished.error);
    }
    Ok(finished.result(match head {
        Some(head) if Some(head.as_str()) != head_before => OperationOutcome::Completed { head },
        _ => OperationOutcome::UpToDate,
    }))
}

/// Whether the files of an operation are there. Unlike [`repo::operations`], this looks at each
/// operation apart, whatever contains it.
pub(crate) async fn is_in_progress(
    git: &Git,
    git_dir: &Path,
    operation: OperationKind,
) -> Result<bool> {
    let is_rebasing = || is_rebasing(git_dir);
    let todo = || read_state(git_dir, "sequencer/todo").unwrap_or_default();
    Ok(match operation {
        OperationKind::Merge => git_dir.join("MERGE_HEAD").exists(),
        OperationKind::Rebase => is_rebasing(),
        // A rebase leaves the same traces when it stops on a commit.
        OperationKind::CherryPick => {
            todo().starts_with("pick ")
                || (!is_rebasing() && has_ref(git, "CHERRY_PICK_HEAD").await?)
        }
        OperationKind::Revert => {
            todo().starts_with("revert ") || (!is_rebasing() && has_ref(git, "REVERT_HEAD").await?)
        }
        OperationKind::ApplyMailbox => git_dir.join("rebase-apply/applying").exists(),
        OperationKind::Bisect => git_dir.join("BISECT_LOG").exists(),
    })
}

pub(crate) fn is_rebasing(git_dir: &Path) -> bool {
    git_dir.join("rebase-merge").is_dir() || git_dir.join("rebase-apply/rebasing").exists()
}

async fn has_ref(git: &Git, name: &str) -> Result<bool> {
    Ok(repo::try_resolve(git, &Revision::new(name)?)
        .await?
        .is_some())
}

async fn applied_commit(git: &Git, git_dir: &Path) -> Result<Option<String>> {
    for name in ["CHERRY_PICK_HEAD", "REVERT_HEAD", "REBASE_HEAD"] {
        // The last one survives the end of the step, and even of the rebase.
        if name == "REBASE_HEAD" && !git_dir.join("rebase-merge/stopped-sha").exists() {
            continue;
        }
        if let Some(commit) = repo::try_resolve(git, &Revision::new(name)?).await? {
            return Ok(Some(commit));
        }
    }
    Ok(None)
}

/// Why a rebase, cherry-pick or revert in progress is stopped, from the files it left.
pub(crate) async fn stop_reason(git: &Git, git_dir: &Path) -> Result<StopReason> {
    if !conflict::paths(git).await?.is_empty() {
        return Ok(StopReason::Conflicts);
    }
    let done = read_state(git_dir, "rebase-merge/done").unwrap_or_default();
    let last = done.lines().rfind(|line| !line.trim().is_empty());
    let command = last.and_then(|line| line.split_whitespace().next());
    // Git keeps the commit to amend after an `edit`, but also when it cannot meld another one.
    let has_target = git_dir.join("rebase-merge/amend").exists();
    if has_target && matches!(command, Some("edit" | "e")) {
        return Ok(StopReason::Edit);
    }
    let is_applying = git_dir.join("rebase-merge/stopped-sha").exists()
        || has_ref(git, "CHERRY_PICK_HEAD").await?
        || has_ref(git, "REVERT_HEAD").await?;
    if is_applying {
        let has_no_change = git
            .read("diff")
            .args(["--cached", "--quiet", "--no-ext-diff"])
            .ok_codes(&[0, 1])
            .run()
            .await?
            .success();
        return Ok(if has_no_change && !has_target {
            StopReason::EmptyCommit
        } else {
            StopReason::Conflicts
        });
    }
    Ok(match command {
        Some("exec" | "x") => StopReason::ExecFailed,
        Some("break" | "b") => StopReason::Break,
        // The patch-based rebase and mailboxes keep no trace of this kind.
        _ if git_dir.join("rebase-apply").is_dir() => StopReason::Conflicts,
        _ => StopReason::Blocked,
    })
}

/// Refuses to start while files are in conflict or while the same operation is in progress. Git
/// refuses too, but an operation that was already there would look like one that just stopped.
pub(crate) async fn check_can_start(git: &Git, operations: &[OperationKind]) -> Result<()> {
    let git_dir = repo::git_dir(git).await?;
    for operation in operations {
        if is_in_progress(git, &git_dir, *operation).await? {
            return Err(GitError::new(
                GitErrorKind::OperationInProgress,
                "finish or abort the operation in progress first",
            ));
        }
    }
    check_no_conflict(git).await
}

pub(crate) async fn check_no_conflict(git: &Git) -> Result<()> {
    let conflicts = conflict::paths(git).await?;
    if conflicts.is_empty() {
        return Ok(());
    }
    let names: Vec<String> = conflicts.iter().map(RepoPath::display).collect();
    Err(GitError::new(
        GitErrorKind::UnmergedFiles,
        format!("files are still in conflict: {}", names.join(", ")),
    ))
}

pub(crate) fn not_in_progress(what: &str) -> GitError {
    GitError::new(
        GitErrorKind::NoOperationInProgress,
        format!("there is no {what} in progress"),
    )
}
