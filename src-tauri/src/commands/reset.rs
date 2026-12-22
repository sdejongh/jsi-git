//! Moving the current branch and restoring files. All of it can be undone.

use git_core::{
    RepoPath,
    reset::{self, ResetMode, RestoreOptions},
    undo::{AtRisk, SnapshotRequest},
    validate::Revision,
};

use super::State;
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
};

/// Moves the current branch to `target`, or to HEAD if not given.
#[tauri::command]
pub async fn reset_run(
    state: State<'_>,
    repo_id: RepoId,
    mode: ResetMode,
    target: Option<Revision>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let at_risk = match mode {
        // Replaces untracked files that exist in the target, without a word.
        ResetMode::Hard => AtRisk::Checkout(target.clone().unwrap_or_else(Revision::head)),
        _ => AtRisk::Tracked,
    };
    let request = SnapshotRequest::worktree("reset").at_risk(at_risk);
    let request = match &target {
        Some(target) => request.detail(target.to_string()),
        None => request,
    };
    state
        .write(&repo_id, "reset_run")
        .op(op_id)
        .undoable(request)
        .run(|git| async move { reset::reset(&git, mode, target.as_ref()).await })
        .await
}

/// Puts files back as they are in a revision, in the index, in the worktree or in both.
#[tauri::command]
pub async fn restore_paths(
    state: State<'_>,
    repo_id: RepoId,
    paths: Vec<RepoPath>,
    options: RestoreOptions,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let request = SnapshotRequest::worktree("restore").at_risk(AtRisk::Paths(paths.clone()));
    state
        .write(&repo_id, "restore_paths")
        .op(op_id)
        .undoable(request)
        .run(|git| async move { reset::restore(&git, &paths, &options).await })
        .await
}
