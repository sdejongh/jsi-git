//! Committing patches received by mail (`git am`). Every step but quitting can be undone.

use git_core::{
    patch::{self, AmOptions, AmOutcome, PatchSource},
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

/// Runs the `applypatch` hooks.
#[tauri::command]
pub async fn am_apply(
    state: State<'_>,
    repo_id: RepoId,
    source: PatchSource,
    options: Option<AmOptions>,
    op_id: Option<OpId>,
) -> AppResult<AmOutcome> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "am_apply")
        .op(op_id)
        .undoable(step("am"))
        .run(|git| async move { patch::am(&git, &source, &options).await })
        .await
}

#[tauri::command]
pub async fn am_continue(
    state: State<'_>,
    repo_id: RepoId,
    op_id: Option<OpId>,
) -> AppResult<AmOutcome> {
    state
        .write(&repo_id, "am_continue")
        .op(op_id)
        .undoable(step("amContinue"))
        .run(|git| async move { patch::am_continue(&git).await })
        .await
}

#[tauri::command]
pub async fn am_skip(
    state: State<'_>,
    repo_id: RepoId,
    op_id: Option<OpId>,
) -> AppResult<AmOutcome> {
    state
        .write(&repo_id, "am_skip")
        .op(op_id)
        .undoable(step("amSkip"))
        .run(|git| async move { patch::am_skip(&git).await })
        .await
}

#[tauri::command]
pub async fn am_abort(state: State<'_>, repo_id: RepoId, op_id: Option<OpId>) -> AppResult<()> {
    state
        .write(&repo_id, "am_abort")
        .op(op_id)
        .undoable(step("amAbort"))
        .run(|git| async move { patch::am_abort(&git).await })
        .await
}

/// Forgets the series and keeps what was committed.
#[tauri::command]
pub async fn am_quit(state: State<'_>, repo_id: RepoId, op_id: Option<OpId>) -> AppResult<()> {
    state
        .write(&repo_id, "am_quit")
        .op(op_id)
        .run(|git| async move { patch::am_quit(&git).await })
        .await
}
