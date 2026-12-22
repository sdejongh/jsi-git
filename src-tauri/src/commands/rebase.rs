//! Rebasing, at once or with a list of steps. A rebase that stops is a result. Every step can be
//! undone.

use git_core::{
    outcome::{ContinueOptions, OperationResult},
    rebase::{
        self, RangeDiffEntry, RebaseOptions, RebasePlan, RebaseState, RebaseStep, RebaseTarget,
    },
    undo::SnapshotRequest,
    validate::RevisionRange,
};

use super::State;
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
};

/// Any local branch can move, with `updateRefs`. The stashes hold what autostash sets aside.
fn step(operation: &str) -> SnapshotRequest {
    SnapshotRequest::worktree(operation).with_refs(["refs/heads/", "refs/stash"])
}

/// Rebases without asking anything. `exec` commands of the options run in a shell.
#[tauri::command]
pub async fn rebase_run(
    state: State<'_>,
    repo_id: RepoId,
    target: Option<RebaseTarget>,
    options: Option<RebaseOptions>,
    op_id: Option<OpId>,
) -> AppResult<OperationResult> {
    let target = target.unwrap_or_default();
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "rebase_run")
        .op(op_id)
        .undoable(step("rebase"))
        .run(|git| async move { rebase::rebase(&git, &target, &options).await })
        .await
}

/// The list of steps of an interactive rebase, to change and give to `rebase_start`.
#[tauri::command]
pub async fn rebase_plan(
    state: State<'_>,
    repo_id: RepoId,
    target: Option<RebaseTarget>,
    options: Option<RebaseOptions>,
    op_id: Option<OpId>,
) -> AppResult<RebasePlan> {
    let target = target.unwrap_or_default();
    let options = options.unwrap_or_default();
    state
        .read(&repo_id, "rebase_plan")
        .op(op_id)
        .run(|git| async move { rebase::plan(&git, &target, &options).await })
        .await
}

/// Executes the steps. `target`, `options` and `head` are those of the plan: fails with
/// `staleDiff` if the branch moved since.
#[tauri::command]
pub async fn rebase_start(
    state: State<'_>,
    repo_id: RepoId,
    target: Option<RebaseTarget>,
    options: Option<RebaseOptions>,
    head: String,
    steps: Vec<RebaseStep>,
    op_id: Option<OpId>,
) -> AppResult<OperationResult> {
    let target = target.unwrap_or_default();
    let options = options.unwrap_or_default();
    // Refs that `update-ref` steps move outside the branches.
    let others = steps.iter().filter_map(|step| match step {
        RebaseStep::UpdateRef { name } => Some(name.as_str().to_owned()),
        _ => None,
    });
    let request = step("rebase").with_refs(others);
    state
        .write(&repo_id, "rebase_start")
        .op(op_id)
        .undoable(request)
        .run(|git| async move { rebase::start(&git, &target, &options, &head, &steps).await })
        .await
}

/// The rebase that waits for the user, if any.
#[tauri::command]
pub async fn rebase_state(state: State<'_>, repo_id: RepoId) -> AppResult<Option<RebaseState>> {
    state
        .read(&repo_id, "rebase_state")
        .run(|git| async move { rebase::state(&git).await })
        .await
}

/// Replaces the steps that remain.
#[tauri::command]
pub async fn rebase_edit_todo(
    state: State<'_>,
    repo_id: RepoId,
    steps: Vec<RebaseStep>,
) -> AppResult<()> {
    state
        .write(&repo_id, "rebase_edit_todo")
        .run(|git| async move { rebase::edit_todo(&git, &steps).await })
        .await
}

#[tauri::command]
pub async fn rebase_continue(
    state: State<'_>,
    repo_id: RepoId,
    options: Option<ContinueOptions>,
    op_id: Option<OpId>,
) -> AppResult<OperationResult> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "rebase_continue")
        .op(op_id)
        .undoable(step("rebaseContinue"))
        .run(|git| async move { rebase::continue_rebase(&git, &options).await })
        .await
}

/// Leaves out the current commit.
#[tauri::command]
pub async fn rebase_skip(
    state: State<'_>,
    repo_id: RepoId,
    op_id: Option<OpId>,
) -> AppResult<OperationResult> {
    state
        .write(&repo_id, "rebase_skip")
        .op(op_id)
        .undoable(step("rebaseSkip"))
        .run(|git| async move { rebase::skip_rebase(&git).await })
        .await
}

/// Goes back to the state before the rebase.
#[tauri::command]
pub async fn rebase_abort(state: State<'_>, repo_id: RepoId, op_id: Option<OpId>) -> AppResult<()> {
    state
        .write(&repo_id, "rebase_abort")
        .op(op_id)
        .undoable(step("rebaseAbort"))
        .run(|git| async move { rebase::abort_rebase(&git).await })
        .await
}

/// Forgets the rebase and stays on the detached HEAD.
#[tauri::command]
pub async fn rebase_quit(state: State<'_>, repo_id: RepoId, op_id: Option<OpId>) -> AppResult<()> {
    state
        .write(&repo_id, "rebase_quit")
        .op(op_id)
        .run(|git| async move { rebase::quit_rebase(&git).await })
        .await
}

/// Compares two versions of a series of commits.
#[tauri::command]
pub async fn rebase_range_diff(
    state: State<'_>,
    repo_id: RepoId,
    old: RevisionRange,
    new: RevisionRange,
    op_id: Option<OpId>,
) -> AppResult<Vec<RangeDiffEntry>> {
    state
        .read(&repo_id, "rebase_range_diff")
        .op(op_id)
        .run(|git| async move { rebase::range_diff(&git, &old, &new).await })
        .await
}
