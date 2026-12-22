//! Applying the commits of a branch again, elsewhere or differently.
//!
//! [`rebase`] does it at once. For an interactive rebase, [`plan`] gives the list of steps, the UI
//! lets the user change it, and [`start`] executes it. Everything is in the list, messages
//! included, so no editor is ever needed, whatever happens in the middle: a conflict, a restart of
//! the application, or a terminal.
//!
//! While a rebase is stopped, [`state`] tells where it is, and [`edit_todo`] changes what remains.
//!
//! **Destructive**: [`rebase`] and [`start`] rewrite the branch, and with
//! [`RebaseStep::UpdateRef`] others too. [`skip_rebase`] and [`abort_rebase`] lose the changes in
//! progress. The caller takes a restore point first.

mod range_diff;
mod todo;

use std::{
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;
use ts_rs::TS;

use crate::{
    commit::{self, CommitContent, CommitOptions, Signing, commit_tree},
    conflict,
    error::{GitError, GitErrorKind, Result},
    merge::StrategyOptions,
    message::{
        CAPTURE_EDITOR, CAPTURE_TITLE, clean, editor_writing, read_state, removing_comments,
        unattended, without_conflict_notes, write_state,
    },
    outcome::{
        ContinueOptions, Finished, OperationResult, StopReason, check_can_start, check_no_conflict,
        conclude, is_rebasing, not_in_progress, stop_reason,
    },
    path::RepoPath,
    pick::EmptyCommits,
    repo::{self, OperationKind},
    runner::{Cmd, Feature, Git},
    validate::{BranchName, CommitId, Revision, no_nul},
};
use todo::Start;

pub use range_diff::{RangeDiffCommit, RangeDiffEntry, RangeDiffStatus, range_diff};
pub use todo::{RebaseCommit, RebaseLabel, RebaseStep};

/// How the temporary worktrees of [`plan`] are named. They are not worth showing to anyone.
pub const PLAN_WORKTREE_PREFIX: &str = "jsi-git-plan-";

/// The commits to rebase, and where.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct RebaseTarget {
    /// The commits that are not in this one are rebased. If not given, all of them, down to the
    /// first (`--root`).
    pub upstream: Option<Revision>,
    /// Where to apply them: `upstream` if not given.
    pub onto: Option<Revision>,
    /// Switches to this branch first. The current one if not given.
    pub branch: Option<BranchName>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct RebaseOptions {
    /// Melds the commits made by [`commit::fixup`] into their target. As configured if not given.
    pub autosquash: Option<bool>,
    /// Sets uncommitted changes aside during the rebase. As configured if not given.
    pub autostash: Option<bool>,
    /// Also moves the other branches that point to rebased commits. As configured if not given.
    pub update_refs: Option<bool>,
    /// Recreates merges, instead of making the history linear. As configured if not given.
    pub rebase_merges: Option<bool>,
    /// What to do with the commits that become empty. Skips them if not given.
    pub empty: Option<EmptyCommits>,
    /// Also applies the commits whose changes are already in `upstream`.
    #[ts(as = "Option<_>", optional)]
    pub reapply_cherry_picks: bool,
    /// Keeps the current base: only to change the commits. Not with [`RebaseTarget::onto`].
    #[ts(as = "Option<_>", optional)]
    pub keep_base: bool,
    /// Uses the reflog of `upstream` to leave out commits it no longer has.
    #[ts(as = "Option<_>", optional)]
    pub fork_point: bool,
    /// Creates new commits even where nothing changes.
    #[ts(as = "Option<_>", optional)]
    pub force: bool,
    #[ts(as = "Option<_>", optional)]
    pub strategy: StrategyOptions,
    #[ts(as = "Option<_>", optional)]
    pub signoff: bool,
    #[ts(as = "Option<_>", optional)]
    pub signing: Signing,
    #[ts(as = "Option<_>", optional)]
    pub committer_date_is_author_date: bool,
    /// Uses the current date as that of the author.
    #[ts(as = "Option<_>", optional)]
    pub reset_author_date: bool,
    /// Skips the `pre-rebase` hook.
    #[ts(as = "Option<_>", optional)]
    pub no_verify: bool,
    /// Shell commands to run after each commit. In [`start`], they are steps instead.
    #[ts(as = "Option<_>", optional)]
    pub exec: Vec<String>,
}

fn on_off(enabled: bool, option: &str) -> String {
    format!("--{}{option}", if enabled { "" } else { "no-" })
}

/// `git` comes from [`unattended`] or [`removing_comments`].
fn rebase_command(git: &Git) -> Cmd {
    // Dropping commits by removing their line is not a mistake here.
    git.with_config("rebase.missingCommitsCheck", "ignore")
        // A line break in this format makes git fail.
        .with_config("rebase.instructionFormat", "%s")
        .write("rebase")
        .implicit_progress()
}

/// Adds the options and the commits. `steps` is given to execute a list that is already made.
fn configure(
    cmd: Cmd,
    target: &RebaseTarget,
    options: &RebaseOptions,
    steps: Option<&[RebaseStep]>,
) -> Result<Cmd> {
    let mut cmd = cmd
        // The other one, which works on patches, cannot do half of this.
        .arg("--merge")
        .args(options.autostash.map(|on| on_off(on, "autostash")))
        .arg(match options.empty.unwrap_or(EmptyCommits::Skip) {
            EmptyCommits::Skip => "--empty=drop",
            EmptyCommits::Keep => "--empty=keep",
            // Named `stop` since git 2.45, which still accepts this.
            EmptyCommits::Stop => "--empty=ask",
        })
        .arg_if(options.reapply_cherry_picks, "--reapply-cherry-picks")
        .arg_if(options.keep_base, "--keep-base")
        .arg_if(options.force, "--force-rebase")
        .arg_if(options.signoff, "--signoff")
        .args(options.signing.arg()?)
        .arg_if(
            options.committer_date_is_author_date,
            "--committer-date-is-author-date",
        )
        .arg_if(options.reset_author_date, "--reset-author-date")
        .arg_if(options.no_verify, "--no-verify");
    if target.upstream.is_some() {
        cmd = cmd.arg(on_off(options.fork_point, "fork-point"));
    }
    if let Some(steps) = steps {
        let moves_refs = steps
            .iter()
            .any(|step| matches!(step, RebaseStep::UpdateRef { .. }));
        let has_labels = steps.iter().any(|step| {
            matches!(
                step,
                RebaseStep::Label { .. } | RebaseStep::Reset { .. } | RebaseStep::Merge { .. }
            )
        });
        cmd = cmd
            .config("rebase.autoSquash", "false")
            .arg(on_off(moves_refs, "update-refs"))
            .arg(on_off(has_labels, "rebase-merges"));
    } else {
        cmd = cmd
            .args(options.autosquash.map(|on| on_off(on, "autosquash")))
            .args(options.update_refs.map(|on| on_off(on, "update-refs")))
            .args(options.rebase_merges.map(|on| on_off(on, "rebase-merges")));
        for command in &options.exec {
            if command.trim().is_empty() || command.contains(['\n', '\r']) {
                return Err(GitError::invalid("a command must be on one line"));
            }
            cmd = cmd.arg(format!("--exec={}", no_nul("the command", command)?));
        }
    }
    let cmd = options
        .strategy
        .apply(cmd)?
        .opt("--onto=", target.onto.as_ref());
    Ok(match &target.upstream {
        Some(upstream) => cmd.rev(upstream),
        None => cmd.arg("--root"),
    })
}

/// Rebases the current branch, or that of the target, without asking anything.
/// **Destructive.**
pub async fn rebase(
    git: &Git,
    target: &RebaseTarget,
    options: &RebaseOptions,
) -> Result<OperationResult> {
    check_ready(git).await?;
    let autosquash = match options.autosquash {
        Some(autosquash) => autosquash,
        None => autosquash_setting(git).await?,
    };
    let options = RebaseOptions {
        autosquash: Some(autosquash),
        ..options.clone()
    };
    if autosquash {
        // Left alone, git would write comments in the messages it combines.
        let plan = plan(git, target, &options).await?;
        if !plan.steps.is_empty() {
            return start(git, target, &options, &plan.head, &plan.steps).await;
        }
    }
    let cmd = configure(rebase_command(&unattended(git)), target, &options, None)?;
    launch(git, cmd.revs(&target.branch)).await
}

async fn autosquash_setting(git: &Git) -> Result<bool> {
    let output = git
        .read("config")
        .args(["--type=bool", "--get", "rebase.autoSquash"])
        .ok_codes(&[0, 1])
        .run()
        .await?;
    Ok(output.text() == "true" && git.supports(Feature::PlainAutosquash))
}

async fn check_ready(git: &Git) -> Result<()> {
    let in_the_way = [
        OperationKind::Rebase,
        OperationKind::ApplyMailbox,
        OperationKind::Merge,
        OperationKind::CherryPick,
        OperationKind::Revert,
    ];
    check_can_start(git, &in_the_way).await
}

async fn launch(git: &Git, cmd: Cmd) -> Result<OperationResult> {
    let head_before = repo::try_resolve(git, &Revision::head()).await?;
    let finished = Finished::run(git, cmd, "rebase").await?;
    conclude(git, OperationKind::Rebase, head_before.as_deref(), finished).await
}

/// The steps of an interactive rebase, before the user changes them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RebasePlan {
    /// The commit at the tip of the branch. Give it back to [`start`].
    pub head: String,
    pub steps: Vec<RebaseStep>,
    /// The commits of the steps, each once, with their messages.
    pub commits: Vec<RebaseCommit>,
}

/// Lists what a rebase would do, without doing it and whatever the state of the worktree.
///
/// Git makes the list itself, in a temporary worktree without files. It is empty if the branch has
/// no commit of its own: only [`rebase`] can then move it.
pub async fn plan(git: &Git, target: &RebaseTarget, options: &RebaseOptions) -> Result<RebasePlan> {
    let head = tip(git, target).await?;
    // `HEAD` and similar names are not the same in the temporary worktree.
    let resolved = async |revision: &Option<Revision>| match revision {
        Some(revision) => Revision::new(repo::resolve(git, revision).await?).map(Some),
        None => Ok::<_, GitError>(None),
    };
    let resolved = RebaseTarget {
        // The fork point is searched in the reflog of a branch, so it needs its name.
        upstream: if options.fork_point {
            target.upstream.clone()
        } else {
            resolved(&target.upstream).await?
        },
        onto: resolved(&target.onto).await?,
        branch: None,
    };
    let worktree = TemporaryWorktree::create(git).await?;
    let list = generate_list(&git.at(&worktree.path), &resolved, options, &head).await;
    worktree.remove(git).await?;

    let steps = todo::parse(&list?)?;
    Ok(RebasePlan {
        head,
        commits: todo::commits(git, &steps).await?,
        steps,
    })
}

async fn tip(git: &Git, target: &RebaseTarget) -> Result<String> {
    let tip = target.branch.clone().map_or(Revision::head(), Into::into);
    repo::resolve(git, &tip).await
}

async fn generate_list(
    git: &Git,
    target: &RebaseTarget,
    options: &RebaseOptions,
    head: &str,
) -> Result<String> {
    let options = RebaseOptions {
        autostash: Some(false),
        no_verify: true,
        ..options.clone()
    };
    let git = unattended(git)
        .with_config("core.commentChar", "#")
        .with_config("core.abbrev", "no")
        .with_config("rebase.abbreviateCommands", "false");
    let cmd = configure(rebase_command(&git), target, &options, None)?
        .arg("--interactive")
        .env("GIT_SEQUENCE_EDITOR", CAPTURE_EDITOR)
        .rev(head);
    let line = cmd.command_line();
    let output = cmd.output().await?;
    let printed = output.text();
    // The editor fails on purpose, to stop there. If it did not run, the failure is a real one.
    match printed.split_once(CAPTURE_TITLE) {
        Some((_, list)) => Ok(list.trim_start().to_owned()),
        None => Err(GitError::from_exit(
            "rebase",
            line,
            output.exit_code,
            &crate::runner::redact(&printed),
            &output.stderr,
        )),
    }
}

/// Executes a list made from [`plan`]. **Destructive.**
///
/// The target and the options must be those of the plan. `head` too: if the branch moved since,
/// fails with [`StaleDiff`](crate::GitErrorKind::StaleDiff). Commits that are in no step are
/// dropped.
pub async fn start(
    git: &Git,
    target: &RebaseTarget,
    options: &RebaseOptions,
    head: &str,
    steps: &[RebaseStep],
) -> Result<OperationResult> {
    check_ready(git).await?;
    if tip(git, target).await? != head {
        return Err(GitError::new(
            GitErrorKind::StaleDiff,
            "the branch moved since its commits were listed",
        ));
    }
    let signoff = if options.signoff {
        Some(signoff_line(git).await?)
    } else {
        None
    };
    let list = todo::write(git, steps, Start::New, signoff.as_deref()).await?;
    let cmd = configure(
        rebase_command(&unattended(git)),
        target,
        options,
        Some(steps),
    )?
    .arg("--interactive")
    .env("GIT_SEQUENCE_EDITOR", editor_writing(git, &list).await?)
    .revs(&target.branch);
    launch(git, cmd).await
}

async fn signoff_line(git: &Git) -> Result<String> {
    // `<name> <<email>> <time> <zone>`
    let identity = git
        .read("var")
        .arg("GIT_COMMITTER_IDENT")
        .run()
        .await?
        .text();
    let end = identity.rfind('>').map_or(identity.len(), |end| end + 1);
    Ok(format!("Signed-off-by: {}", &identity[..end]))
}

/// A worktree without files, at a commit without files, where git agrees to start a rebase.
struct TemporaryWorktree {
    path: PathBuf,
}

/// In case [`TemporaryWorktree::remove`] is never reached. Git forgets the worktree later.
impl Drop for TemporaryWorktree {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

impl TemporaryWorktree {
    async fn create(git: &Git) -> Result<Self> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let tree = git
            .read("hash-object")
            .args(["-t", "tree", "-w", "--stdin"])
            .stdin("")
            .run()
            .await?
            .text();
        // Always the same commit, rather than one more each time.
        let nobody = ["AUTHOR", "COMMITTER"]
            .iter()
            .fold(git.clone(), |git, role| {
                git.with_env(format!("GIT_{role}_NAME"), "jsi-git")
                    .with_env(format!("GIT_{role}_EMAIL"), "jsi-git")
                    .with_env(format!("GIT_{role}_DATE"), "@0 +0000")
            });
        let commit = commit_tree(&nobody, &tree, &[], "empty").await?;
        let name = format!(
            "{PLAN_WORKTREE_PREFIX}{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        );
        let path = repo::git_dir(git).await?.join(name);
        let worktree = Self { path };
        git.write("worktree")
            .args(["add", "--quiet", "--detach", "--no-checkout"])
            .arg(&worktree.path)
            .arg(commit)
            .run()
            .await?;
        Ok(worktree)
    }

    async fn remove(self, git: &Git) -> Result<()> {
        // Also after a cancellation
        git.with_cancel(CancellationToken::new())
            .write("worktree")
            .args(["remove", "--force"])
            .arg(&self.path)
            .run()
            .await?;
        Ok(())
    }
}

/// A rebase that waits for the user.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RebaseState {
    /// The branch being rebased. `None` if HEAD was detached.
    pub branch: Option<String>,
    /// The commit the new history builds upon.
    pub onto: Option<String>,
    /// The tip before the rebase.
    pub original_head: Option<String>,
    pub reason: StopReason,
    pub conflicts: Vec<RepoPath>,
    /// The commit being applied, in its original version.
    pub commit: Option<String>,
    /// The message it will have, which [`ContinueOptions::message`] can replace. `None` if a
    /// following step decides, or if there is nothing to commit.
    pub message: Option<String>,
    /// The steps already executed, the current one included. Empty, as well as `todo`, for a
    /// rebase started elsewhere with `--apply`.
    pub done: Vec<RebaseStep>,
    /// What remains, for [`edit_todo`].
    pub todo: Vec<RebaseStep>,
    /// The commits of all these steps.
    pub commits: Vec<RebaseCommit>,
    pub can_edit_todo: bool,
}

/// The rebase in progress, if any.
pub async fn state(git: &Git) -> Result<Option<RebaseState>> {
    let git_dir = repo::git_dir(git).await?;
    if !is_rebasing(&git_dir) {
        return Ok(None);
    }
    let has_steps = git_dir.join("rebase-merge").is_dir();
    let (directory, current) = if has_steps {
        ("rebase-merge", "stopped-sha")
    } else {
        ("rebase-apply", "original-commit")
    };
    let read = |name: &str| -> Option<String> {
        let content = read_state(&git_dir, &format!("{directory}/{name}"))?;
        Some(content.trim_end().to_owned())
    };
    let done = todo::parse(&read("done").unwrap_or_default())?;
    let remaining = todo::parse(&read("git-rebase-todo").unwrap_or_default())?;
    let commits = todo::commits(git, done.iter().chain(&remaining)).await?;

    let reason = stop_reason(git, &git_dir).await?;
    let is_applying = matches!(reason, StopReason::Conflicts | StopReason::EmptyCommit);
    let sets_message = |step: &RebaseStep| {
        matches!(
            step,
            RebaseStep::Fixup {
                use_message: true,
                ..
            }
        )
    };
    let is_decided_later = remaining
        .iter()
        .take_while(|step| step.is_meld())
        .any(sets_message);
    let commit = match read(current) {
        Some(id) if is_applying || reason == StopReason::Edit => {
            repo::try_resolve(git, &Revision::new(id)?).await?
        }
        _ => None,
    };
    let done = todo::fold(done, &commits);
    let todo = todo::fold(remaining, &commits);
    // Those that only carry messages are not commits of the user.
    let is_used = |commit: &RebaseCommit| {
        let mut ids = done.iter().chain(&todo).filter_map(RebaseStep::commit);
        ids.any(|id| commit.commit.oid.starts_with(id.as_str()))
    };
    Ok(Some(RebaseState {
        branch: read("head-name")
            .and_then(|name| name.strip_prefix("refs/heads/").map(str::to_owned)),
        onto: read("onto"),
        original_head: read("orig-head"),
        reason,
        conflicts: conflict::paths(git).await?,
        commit,
        message: if is_applying && !is_decided_later && has_steps {
            kept_message(&git_dir)
        } else {
            None
        },
        commits: commits.into_iter().filter(is_used).collect(),
        done,
        todo,
        can_edit_todo: has_steps,
    }))
}

/// The message git will give to the commit being applied, as the user would want it.
fn kept_message(git_dir: &Path) -> Option<String> {
    // While melding commits, git keeps the comments of its proposal in `message`, but here is what
    // it uses if only the first message is kept, as in all lists made here.
    let message = read_state(git_dir, "rebase-merge/message-fixup")
        .or_else(|| read_state(git_dir, "rebase-merge/message"))?;
    let message = clean(without_conflict_notes(&message)).ok()?;
    Some(message.trim_end().to_owned())
}

/// Whether messages with the comments of git are going to be used: the rebase was started
/// elsewhere, and melds commits with their messages.
fn has_commented_messages(git_dir: &Path) -> bool {
    let exists = |name: &str| git_dir.join("rebase-merge").join(name).exists();
    let todo = read_state(git_dir, "rebase-merge/git-rebase-todo").unwrap_or_default();
    (exists("message-squash") && !exists("message-fixup"))
        || todo
            .lines()
            .any(|line| line.starts_with("squash ") || line.starts_with("s "))
}

/// Replaces the steps that remain, given by [`RebaseState::todo`].
pub async fn edit_todo(git: &Git, steps: &[RebaseStep]) -> Result<()> {
    let git_dir = check_in_progress(git).await?;
    if !git_dir.join("rebase-merge").is_dir() {
        return Err(GitError::new(
            GitErrorKind::Unsupported,
            "this rebase was started with --apply, and has no steps to edit",
        ));
    }
    let signoff = if git_dir.join("rebase-merge/signoff").exists() {
        Some(signoff_line(git).await?)
    } else {
        None
    };
    let list = if steps.is_empty() {
        // Nothing remains to be done, which is a valid choice here.
        "noop\n".to_owned()
    } else {
        // The first steps can complete the message of the last commit.
        let before = if stop_reason(git, &git_dir).await? == StopReason::Conflicts {
            kept_message(&git_dir)
        } else {
            let commit = CommitId::new(repo::resolve(git, &Revision::head()).await?)?;
            let head = todo::commits(git, &[RebaseStep::Pick { commit }]).await?;
            head.into_iter().next().map(|head| head.message)
        };
        todo::write(git, steps, Start::After(before), signoff.as_deref()).await?
    };
    rebase_command(&unattended(git))
        .arg("--edit-todo")
        .env("GIT_SEQUENCE_EDITOR", editor_writing(git, &list).await?)
        .run()
        .await?;
    Ok(())
}

async fn check_in_progress(git: &Git) -> Result<PathBuf> {
    let git_dir = repo::git_dir(git).await?;
    if is_rebasing(&git_dir) {
        Ok(git_dir)
    } else {
        Err(not_in_progress("rebase"))
    }
}

/// Commits the current step, once its conflicts are resolved, and executes the following ones.
///
/// After [`StopReason::Edit`], what is staged is added to the commit being edited.
/// After [`StopReason::EmptyCommit`], the commit is left out unless `allow_empty` is set.
pub async fn continue_rebase(git: &Git, options: &ContinueOptions) -> Result<OperationResult> {
    let git_dir = check_in_progress(git).await?;
    check_no_conflict(git).await?;
    let mut runner = unattended(git);

    if git_dir.join("rebase-merge").is_dir() {
        let reason = stop_reason(git, &git_dir).await?;
        let commit_options = CommitOptions {
            message: options.message.clone(),
            content: CommitContent::Staged,
            allow_empty: true,
            no_verify: options.no_verify,
            ..CommitOptions::default()
        };
        match reason {
            StopReason::EmptyCommit if options.allow_empty => {
                let commit_options = CommitOptions {
                    message: options.message.clone().or_else(|| kept_message(&git_dir)),
                    ..commit_options
                };
                commit::commit(git, &commit_options).await?;
            }
            StopReason::Edit if options.message.is_some() => {
                let commit_options = CommitOptions {
                    amend: true,
                    ..commit_options
                };
                commit::commit(git, &commit_options).await?;
            }
            _ if has_commented_messages(&git_dir) && options.message.is_none() => {
                // Leave the comments to git, as if an editor accepted its proposal.
                runner = removing_comments(git);
            }
            _ if git_dir.join("rebase-merge/message").exists() => {
                // Git would commit its comments too.
                let kept = kept_message(&git_dir);
                if let Some(message) = options.message.as_ref().or(kept.as_ref()) {
                    write_state(&git_dir, "rebase-merge/message", &clean(message)?)?;
                }
            }
            _ => {}
        }
    }
    let finished = Finished::run(git, rebase_command(&runner).arg("--continue"), "rebase").await?;
    conclude(git, OperationKind::Rebase, None, finished).await
}

/// Gives up the current commit and executes the following steps. **Destructive.**
pub async fn skip_rebase(git: &Git) -> Result<OperationResult> {
    let git_dir = check_in_progress(git).await?;
    let runner = if has_commented_messages(&git_dir) {
        removing_comments(git)
    } else {
        unattended(git)
    };
    let finished = Finished::run(git, rebase_command(&runner).arg("--skip"), "rebase").await?;
    conclude(git, OperationKind::Rebase, None, finished).await
}

/// Goes back to the state before the rebase. **Destructive.**
pub async fn abort_rebase(git: &Git) -> Result<()> {
    check_in_progress(git).await?;
    git.write("rebase").arg("--abort").run().await?;
    Ok(())
}

/// Forgets the rebase and stays where it is, on a detached HEAD.
pub async fn quit_rebase(git: &Git) -> Result<()> {
    check_in_progress(git).await?;
    git.write("rebase").arg("--quit").run().await?;
    Ok(())
}
