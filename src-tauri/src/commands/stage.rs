//! Moving changes to and from the index. Those that discard changes can be undone.

use git_core::{
    RepoPath,
    stage::{self, PartialChange},
    undo::{AtRisk, SnapshotRequest},
};

use super::State;
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
};

#[tauri::command]
pub async fn stage_paths(
    state: State<'_>,
    repo_id: RepoId,
    paths: Vec<RepoPath>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "stage_paths")
        .op(op_id)
        .run(|git| async move { stage::stage_paths(&git, &paths).await })
        .await
}

#[tauri::command]
pub async fn stage_all(state: State<'_>, repo_id: RepoId, op_id: Option<OpId>) -> AppResult<()> {
    state
        .write(&repo_id, "stage_all")
        .op(op_id)
        .run(|git| async move { stage::stage_all(&git).await })
        .await
}

#[tauri::command]
pub async fn stage_lines(
    state: State<'_>,
    repo_id: RepoId,
    change: PartialChange,
) -> AppResult<()> {
    state
        .write(&repo_id, "stage_lines")
        .run(|git| async move { stage::stage_lines(&git, &change).await })
        .await
}

#[tauri::command]
pub async fn unstage_paths(
    state: State<'_>,
    repo_id: RepoId,
    paths: Vec<RepoPath>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "unstage_paths")
        .op(op_id)
        .run(|git| async move { stage::unstage_paths(&git, &paths).await })
        .await
}

#[tauri::command]
pub async fn unstage_all(state: State<'_>, repo_id: RepoId, op_id: Option<OpId>) -> AppResult<()> {
    state
        .write(&repo_id, "unstage_all")
        .op(op_id)
        .run(|git| async move { stage::unstage_all(&git).await })
        .await
}

#[tauri::command]
pub async fn unstage_lines(
    state: State<'_>,
    repo_id: RepoId,
    change: PartialChange,
) -> AppResult<()> {
    state
        .write(&repo_id, "unstage_lines")
        .run(|git| async move { stage::unstage_lines(&git, &change).await })
        .await
}

/// Puts files back as they are in the index, or in HEAD if `staged`. Deletes untracked files.
#[tauri::command]
pub async fn discard_paths(
    state: State<'_>,
    repo_id: RepoId,
    paths: Vec<RepoPath>,
    staged: bool,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "discard_paths")
        .op(op_id)
        .undoable(discarding(&paths))
        .run(|git| async move {
            if staged {
                stage::discard_paths_to_head(&git, &paths).await
            } else {
                stage::discard_paths(&git, &paths).await
            }
        })
        .await
}

#[tauri::command]
pub async fn discard_lines(
    state: State<'_>,
    repo_id: RepoId,
    change: PartialChange,
) -> AppResult<()> {
    state
        .write(&repo_id, "discard_lines")
        .undoable(discarding(std::slice::from_ref(&change.path)))
        .run(|git| async move { stage::discard_lines(&git, &change).await })
        .await
}

fn discarding(paths: &[RepoPath]) -> SnapshotRequest {
    let request = SnapshotRequest::worktree("discard").at_risk(AtRisk::Paths(paths.to_vec()));
    match paths {
        [path] => request.detail(path.display()),
        _ => request,
    }
}
