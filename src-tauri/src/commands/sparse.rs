//! Sparse checkout, partial clones and shallow histories.

use git_core::{
    sparse::{self, BackfillOptions, Deepen, SparseOptions, SparseState},
    validate::RemoteName,
};

use super::State;
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
};

#[tauri::command]
pub async fn sparse_state(state: State<'_>, repo_id: RepoId) -> AppResult<SparseState> {
    state
        .read(&repo_id, "sparse_state")
        .run(|git| async move { sparse::state(&git).await })
        .await
}

/// Keeps only these directories or patterns in the worktree. Changed files stay.
#[tauri::command]
pub async fn sparse_set(
    state: State<'_>,
    repo_id: RepoId,
    entries: Vec<String>,
    options: Option<SparseOptions>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "sparse_set")
        .op(op_id)
        .run(|git| async move { sparse::set(&git, &entries, &options).await })
        .await
}

#[tauri::command]
pub async fn sparse_add(
    state: State<'_>,
    repo_id: RepoId,
    entries: Vec<String>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "sparse_add")
        .op(op_id)
        .run(|git| async move { sparse::add(&git, &entries).await })
        .await
}

#[tauri::command]
pub async fn sparse_reapply(
    state: State<'_>,
    repo_id: RepoId,
    sparse_index: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "sparse_reapply")
        .op(op_id)
        .run(|git| async move { sparse::reapply(&git, sparse_index).await })
        .await
}

#[tauri::command]
pub async fn sparse_disable(
    state: State<'_>,
    repo_id: RepoId,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "sparse_disable")
        .op(op_id)
        .run(|git| async move { sparse::disable(&git).await })
        .await
}

/// Downloads the objects a partial clone lacks.
#[tauri::command]
pub async fn sparse_backfill(
    state: State<'_>,
    repo_id: RepoId,
    options: Option<BackfillOptions>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "sparse_backfill")
        .op(op_id)
        .run(|git| async move { sparse::backfill(&git, &options).await })
        .await
}

/// Fetches more history of a shallow clone.
#[tauri::command]
pub async fn sparse_deepen(
    state: State<'_>,
    repo_id: RepoId,
    remote: Option<RemoteName>,
    amount: Deepen,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "sparse_deepen")
        .op(op_id)
        .run(|git| async move { sparse::deepen(&git, remote.as_ref(), &amount).await })
        .await
}
