//! Cherry-pick and revert. One that stops is a result. Every step can be undone.

use git_core::{
    outcome::{ContinueOptions, OperationResult},
    pick::{self, CherryPickOptions, PickSource, RevertOptions},
    undo::SnapshotRequest,
};

use super::State;
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
};

fn step(operation: &str) -> SnapshotRequest {
    SnapshotRequest::worktree(operation)
}

/// Applies commits on top of HEAD.
#[tauri::command]
pub async fn pick_run(
    state: State<'_>,
    repo_id: RepoId,
    source: PickSource,
    options: Option<CherryPickOptions>,
    op_id: Option<OpId>,
) -> AppResult<OperationResult> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "pick_run")
        .op(op_id)
        .undoable(step("cherryPick"))
        .run(|git| async move { pick::cherry_pick(&git, &source, &options).await })
        .await
}

/// Creates commits that undo others.
#[tauri::command]
pub async fn pick_revert(
    state: State<'_>,
    repo_id: RepoId,
    source: PickSource,
    options: Option<RevertOptions>,
    op_id: Option<OpId>,
) -> AppResult<OperationResult> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "pick_revert")
        .op(op_id)
        .undoable(step("revert"))
        .run(|git| async move { pick::revert(&git, &source, &options).await })
        .await
}

/// Continues whichever of cherry-pick and revert is in progress.
#[tauri::command]
pub async fn pick_continue(
    state: State<'_>,
    repo_id: RepoId,
    options: Option<ContinueOptions>,
    op_id: Option<OpId>,
) -> AppResult<OperationResult> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "pick_continue")
        .op(op_id)
        .undoable(step("pickContinue"))
        .run(|git| async move { pick::continue_pick(&git, &options).await })
        .await
}

#[tauri::command]
pub async fn pick_skip(
    state: State<'_>,
    repo_id: RepoId,
    op_id: Option<OpId>,
) -> AppResult<OperationResult> {
    state
        .write(&repo_id, "pick_skip")
        .op(op_id)
        .undoable(step("pickSkip"))
        .run(|git| async move { pick::skip_pick(&git).await })
        .await
}

#[tauri::command]
pub async fn pick_abort(state: State<'_>, repo_id: RepoId, op_id: Option<OpId>) -> AppResult<()> {
    state
        .write(&repo_id, "pick_abort")
        .op(op_id)
        .undoable(step("pickAbort"))
        .run(|git| async move { pick::abort_pick(&git).await })
        .await
}

/// Stops here and keeps what was applied.
#[tauri::command]
pub async fn pick_quit(state: State<'_>, repo_id: RepoId, op_id: Option<OpId>) -> AppResult<()> {
    state
        .write(&repo_id, "pick_quit")
        .op(op_id)
        .run(|git| async move { pick::quit_pick(&git).await })
        .await
}
