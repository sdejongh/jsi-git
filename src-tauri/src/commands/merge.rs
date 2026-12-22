//! Merging. A merge that stops on conflicts is a result. Every step can be undone.

use git_core::{
    merge::{self, MergeOptions, MergePreview, StrategyOptions},
    outcome::{ContinueOptions, OperationResult},
    undo::SnapshotRequest,
    validate::{BranchName, Revision},
};

use super::State;
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
};

/// The stashes are included for the changes that autostash sets aside.
fn step(operation: &str) -> SnapshotRequest {
    SnapshotRequest::worktree(operation).with_refs(["refs/stash"])
}

#[tauri::command]
pub async fn merge_run(
    state: State<'_>,
    repo_id: RepoId,
    revisions: Vec<Revision>,
    options: Option<MergeOptions>,
    op_id: Option<OpId>,
) -> AppResult<OperationResult> {
    let options = options.unwrap_or_default();
    let names: Vec<&str> = revisions.iter().map(Revision::as_str).collect();
    let request = step("merge").detail(names.join(", "));
    state
        .write(&repo_id, "merge_run")
        .op(op_id)
        .undoable(request)
        .run(|git| async move { merge::merge(&git, &revisions, &options).await })
        .await
}

/// Commits the merge once the conflicts are resolved.
#[tauri::command]
pub async fn merge_continue(
    state: State<'_>,
    repo_id: RepoId,
    options: Option<ContinueOptions>,
    op_id: Option<OpId>,
) -> AppResult<OperationResult> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "merge_continue")
        .op(op_id)
        .undoable(step("mergeContinue"))
        .run(|git| async move { merge::continue_merge(&git, &options).await })
        .await
}

/// Goes back to the state before the merge. Undo brings the resolutions back.
#[tauri::command]
pub async fn merge_abort(state: State<'_>, repo_id: RepoId, op_id: Option<OpId>) -> AppResult<()> {
    state
        .write(&repo_id, "merge_abort")
        .op(op_id)
        .undoable(step("mergeAbort"))
        .run(|git| async move { merge::abort_merge(&git).await })
        .await
}

/// Forgets the merge and keeps the index and the files.
#[tauri::command]
pub async fn merge_quit(state: State<'_>, repo_id: RepoId, op_id: Option<OpId>) -> AppResult<()> {
    state
        .write(&repo_id, "merge_quit")
        .op(op_id)
        .run(|git| async move { merge::quit_merge(&git).await })
        .await
}

/// What a merge would do, without touching anything.
#[tauri::command]
pub async fn merge_preview(
    state: State<'_>,
    repo_id: RepoId,
    revisions: Vec<Revision>,
    strategy: Option<StrategyOptions>,
    op_id: Option<OpId>,
) -> AppResult<MergePreview> {
    let strategy = strategy.unwrap_or_default();
    state
        .read(&repo_id, "merge_preview")
        .op(op_id)
        .run(|git| async move { merge::preview(&git, &revisions, &strategy).await })
        .await
}

#[tauri::command]
pub async fn merge_default_message(
    state: State<'_>,
    repo_id: RepoId,
    revisions: Vec<Revision>,
    into: Option<BranchName>,
) -> AppResult<String> {
    state
        .read(&repo_id, "merge_default_message")
        .run(|git| async move { merge::default_message(&git, &revisions, into.as_ref()).await })
        .await
}
