//! Applying commits again elsewhere (cherry-pick), and undoing them with new commits (revert).
//!
//! Both work through the *sequencer* of git: with several commits, it stops at each conflict, to be
//! continued with [`continue_pick`], whichever of the two is in progress.
//!
//! **Destructive** in that the branch moves: the caller takes a restore point before
//! [`cherry_pick`] and [`revert`], but also before [`skip_pick`] and [`abort_pick`], which lose the
//! resolutions in progress.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    commit::{self, CommitContent, CommitOptions, Signing},
    error::{GitError, Result},
    merge::StrategyOptions,
    message::{clean, editor_writing, read_state, unattended, write_state},
    outcome::{
        ContinueOptions, Finished, OperationOutcome, OperationResult, StopReason, check_can_start,
        check_no_conflict, conclude, is_in_progress, not_in_progress, stop_reason,
    },
    repo::{self, OperationKind},
    runner::{Cmd, Feature, Git},
    validate::{Revision, RevisionRange},
};

/// The commits to pick or revert.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(export)]
pub enum PickSource {
    /// In the order to apply them: usually the oldest first to pick, the newest first to revert.
    Commits { revisions: Vec<Revision> },
    /// All commits of a range, in the right order.
    Range { range: RevisionRange },
}

impl PickSource {
    fn revs(&self) -> Result<Vec<String>> {
        match self {
            Self::Commits { revisions } if revisions.is_empty() => {
                Err(GitError::invalid("no commit is selected"))
            }
            Self::Commits { revisions } => Ok(revisions.iter().map(Revision::peeled).collect()),
            Self::Range { range } => Ok(vec![range.to_string()]),
        }
    }

    fn is_single(&self) -> bool {
        matches!(self, Self::Commits { revisions } if revisions.len() == 1)
    }
}

/// What to do with a commit whose changes are already there.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum EmptyCommits {
    /// Stops and lets the user decide.
    #[default]
    Stop,
    Skip,
    Keep,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct CherryPickOptions {
    /// Replaces the message. Only for a single commit.
    pub message: Option<String>,
    /// To pick merges: the number of the parent, from 1, whose difference with the merge is
    /// applied. Without it, they fail with
    /// [`MainlineRequired`](crate::GitErrorKind::MainlineRequired).
    pub mainline: Option<u32>,
    /// Applies the changes to the index and the worktree without committing.
    #[ts(as = "Option<_>", optional)]
    pub no_commit: bool,
    /// Adds `(cherry picked from commit ...)` to the message.
    #[ts(as = "Option<_>", optional)]
    pub record_origin: bool,
    #[ts(as = "Option<_>", optional)]
    pub signoff: bool,
    #[ts(as = "Option<_>", optional)]
    pub signing: Signing,
    /// Commits that become empty. Those that were empty from the start are always kept. Skipping
    /// them needs git 2.45.
    #[ts(as = "Option<_>", optional)]
    pub empty: EmptyCommits,
    /// Moves the branch without a new commit when the picked one directly follows HEAD.
    #[ts(as = "Option<_>", optional)]
    pub fast_forward: bool,
    #[ts(as = "Option<_>", optional)]
    pub strategy: StrategyOptions,
}

/// Applies the changes of commits on top of HEAD, with their messages and authors.
pub async fn cherry_pick(
    git: &Git,
    source: &PickSource,
    options: &CherryPickOptions,
) -> Result<OperationResult> {
    let cmd = unattended(git)
        .write("cherry-pick")
        .arg("--allow-empty")
        .arg_if(options.record_origin, "-x")
        .arg_if(options.fast_forward, "--ff");
    let cmd = match options.empty {
        EmptyCommits::Stop => cmd,
        EmptyCommits::Keep => cmd.arg("--keep-redundant-commits"),
        EmptyCommits::Skip => {
            git.require(Feature::CherryPickEmpty)?;
            cmd.arg("--empty=drop")
        }
    };
    let common = Common {
        operation: OperationKind::CherryPick,
        message: options.message.as_deref(),
        mainline: options.mainline,
        no_commit: options.no_commit,
        signoff: options.signoff,
        signing: &options.signing,
        strategy: &options.strategy,
    };
    start(git, cmd, source, &common).await
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct RevertOptions {
    /// Replaces the message git proposes, `Revert "..."`. Only for a single commit.
    pub message: Option<String>,
    /// To revert merges: the number of the parent, from 1, to go back to.
    pub mainline: Option<u32>,
    /// Applies the changes to the index and the worktree without committing.
    #[ts(as = "Option<_>", optional)]
    pub no_commit: bool,
    #[ts(as = "Option<_>", optional)]
    pub signoff: bool,
    #[ts(as = "Option<_>", optional)]
    pub signing: Signing,
    #[ts(as = "Option<_>", optional)]
    pub strategy: StrategyOptions,
}

/// Creates commits that undo others.
pub async fn revert(
    git: &Git,
    source: &PickSource,
    options: &RevertOptions,
) -> Result<OperationResult> {
    let common = Common {
        operation: OperationKind::Revert,
        message: options.message.as_deref(),
        mainline: options.mainline,
        no_commit: options.no_commit,
        signoff: options.signoff,
        signing: &options.signing,
        strategy: &options.strategy,
    };
    start(git, unattended(git).write("revert"), source, &common).await
}

struct Common<'a> {
    operation: OperationKind,
    message: Option<&'a str>,
    mainline: Option<u32>,
    no_commit: bool,
    signoff: bool,
    signing: &'a Signing,
    strategy: &'a StrategyOptions,
}

async fn start(
    git: &Git,
    cmd: Cmd,
    source: &PickSource,
    common: &Common<'_>,
) -> Result<OperationResult> {
    let revs = source.revs()?;
    let message = common.message.map(clean).transpose()?;
    if message.is_some() && (!source.is_single() || common.no_commit) {
        return Err(GitError::invalid(
            "a message can only be given for one commit, to be created now",
        ));
    }
    check_can_start(git, &[OperationKind::CherryPick, OperationKind::Revert]).await?;
    let head_before = repo::try_resolve(git, &Revision::head()).await?;

    let mut cmd = cmd
        .arg_if(common.no_commit, "--no-commit")
        .arg_if(common.signoff, "--signoff")
        .opt("--mainline=", common.mainline)
        .args(common.signing.arg()?);
    cmd = match &message {
        Some(message) => cmd
            .arg("--edit")
            .env("GIT_EDITOR", editor_writing(git, message).await?),
        None => cmd.arg("--no-edit"),
    };
    let cmd = common.strategy.apply(cmd)?.revs(revs);

    let finished = Finished::run(git, cmd, subcommand(common.operation)).await?;
    let is_success = finished.output.success();
    let error = finished.error.clone();
    let mut result = conclude(git, common.operation, head_before.as_deref(), finished).await?;
    match &result.outcome {
        // Refused before the first commit, for instance because of a modified file: nothing is
        // really in progress.
        OperationOutcome::Stopped {
            reason: StopReason::Blocked,
            ..
        } if repo::try_resolve(git, &Revision::head()).await? == head_before => {
            git.write(subcommand(common.operation))
                .arg("--quit")
                .run()
                .await?;
            return Err(error);
        }
        // Git forgets the message it did not use yet.
        OperationOutcome::Stopped { .. } => {
            if let Some(message) = &message {
                write_state(&repo::git_dir(git).await?, "MERGE_MSG", message)?;
            }
        }
        _ if common.no_commit && is_success => result.outcome = OperationOutcome::ReadyToCommit,
        _ => {}
    }
    Ok(result)
}

fn subcommand(operation: OperationKind) -> &'static str {
    match operation {
        OperationKind::Revert => "revert",
        _ => "cherry-pick",
    }
}

/// The cherry-pick or revert in progress.
async fn current(git: &Git) -> Result<OperationKind> {
    let git_dir = repo::git_dir(git).await?;
    for operation in [OperationKind::CherryPick, OperationKind::Revert] {
        if is_in_progress(git, &git_dir, operation).await? {
            return Ok(operation);
        }
    }
    Err(not_in_progress("cherry-pick or revert"))
}

/// Commits the current step, once its conflicts are resolved, and applies the following commits.
///
/// If a hook refuses the commit, fails with [`HookFailed`](crate::GitErrorKind::HookFailed), and
/// the operation remains in progress. If the commit changes nothing, fails with
/// [`NothingToCommit`](crate::GitErrorKind::NothingToCommit) unless `allow_empty` is set.
pub async fn continue_pick(git: &Git, options: &ContinueOptions) -> Result<OperationResult> {
    let operation = current(git).await?;
    check_no_conflict(git).await?;
    let git_dir = repo::git_dir(git).await?;

    let mut output = String::new();
    let reason = stop_reason(git, &git_dir).await?;
    if matches!(reason, StopReason::Conflicts | StopReason::EmptyCommit) {
        // Git would run the same command, but could not tell why it failed.
        let done = commit::commit(
            git,
            &CommitOptions {
                message: options.message.clone(),
                content: CommitContent::Staged,
                allow_empty: options.allow_empty,
                no_verify: options.no_verify,
                signing: saved_signing(&git_dir),
                ..CommitOptions::default()
            },
        )
        .await?;
        output = done.output;
        // It was the last one.
        if !is_in_progress(git, &git_dir, operation).await? {
            return Ok(OperationResult {
                outcome: OperationOutcome::Completed { head: done.oid },
                output,
                autostash_conflict: false,
            });
        }
    }
    if reason == StopReason::Blocked {
        retry_step(git, &git_dir).await?;
    }
    let cmd = unattended(git)
        .write(subcommand(operation))
        .arg("--continue");
    let finished = Finished::run(git, cmd, subcommand(operation)).await?;
    let mut result = conclude(git, operation, None, finished).await?;
    result.output = format!("{output}\n{}", result.output).trim().to_owned();
    Ok(result)
}

/// When nothing waits to be committed, git considers that the user did the current step, and passes
/// to the next one. That is wrong if the step could not even start: give git one more to pass.
async fn retry_step(git: &Git, git_dir: &std::path::Path) -> Result<()> {
    let head = repo::try_resolve(git, &Revision::head()).await?;
    let last = read_state(git_dir, "sequencer/abort-safety");
    if head.as_deref() != last.as_deref().map(str::trim) {
        return Ok(()); // There is a new commit.
    }
    if let Some(todo) = read_state(git_dir, "sequencer/todo")
        && let Some(step) = todo.lines().next()
    {
        write_state(git_dir, "sequencer/todo", &format!("{step}\n{todo}"))?;
    }
    Ok(())
}

/// Whether the operation was asked to sign, which git only keeps for several commits.
fn saved_signing(git_dir: &std::path::Path) -> Signing {
    let options = read_state(git_dir, "sequencer/opts").unwrap_or_default();
    let key = options.lines().find_map(|line| {
        let value = line.trim().strip_prefix("gpg-sign")?;
        Some(value.trim_start().strip_prefix('=')?.trim().to_owned())
    });
    match key {
        Some(key) => Signing::Always {
            key: Some(key).filter(|key| !key.is_empty()),
        },
        None => Signing::Default,
    }
}

/// Gives up the current commit and applies the following ones. **Destructive.**
pub async fn skip_pick(git: &Git) -> Result<OperationResult> {
    let operation = current(git).await?;
    let cmd = unattended(git).write(subcommand(operation)).arg("--skip");
    let finished = Finished::run(git, cmd, subcommand(operation)).await?;
    conclude(git, operation, None, finished).await
}

/// Goes back to the state before the operation, including the commits already applied.
/// **Destructive.**
pub async fn abort_pick(git: &Git) -> Result<()> {
    let operation = current(git).await?;
    git.write(subcommand(operation))
        .arg("--abort")
        .run()
        .await?;
    Ok(())
}

/// Stops here: keeps the commits already applied, the index and the worktree.
pub async fn quit_pick(git: &Git) -> Result<()> {
    let operation = current(git).await?;
    git.write(subcommand(operation)).arg("--quit").run().await?;
    Ok(())
}
