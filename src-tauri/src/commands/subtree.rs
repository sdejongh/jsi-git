//! `git subtree`, which some installations lack. What moves the branch can be undone.

use git_core::{
    RepoPath,
    subtree::{self, Subtree, SubtreeOptions},
    undo::SnapshotRequest,
    validate::{BranchName, RemoteUrl, Revision},
};

use super::State;
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
    prompt::binding::Reach,
};

#[tauri::command]
pub async fn subtree_installed(state: State<'_>, repo_id: RepoId) -> AppResult<bool> {
    state
        .read(&repo_id, "subtree_installed")
        .run(|git| async move { subtree::is_installed(&git).await })
        .await
}

/// The directories already added. Works without `git subtree`.
#[tauri::command]
pub async fn subtree_list(state: State<'_>, repo_id: RepoId) -> AppResult<Vec<Subtree>> {
    state
        .read(&repo_id, "subtree_list")
        .run(|git| async move { subtree::list(&git).await })
        .await
}

fn changing(operation: &str, prefix: &RepoPath) -> SnapshotRequest {
    SnapshotRequest::worktree(operation).detail(prefix.display())
}

#[tauri::command]
pub async fn subtree_add(
    state: State<'_>,
    repo_id: RepoId,
    prefix: RepoPath,
    repository: RemoteUrl,
    reference: Revision,
    options: Option<SubtreeOptions>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "subtree_add")
        .reaching(Reach::Url(repository.to_string()))
        .op(op_id)
        .undoable(changing("subtreeAdd", &prefix))
        .run(|git| async move {
            subtree::add(&git, &prefix, &repository, &reference, &options).await
        })
        .await
}

/// A conflict leaves a merge in progress.
#[tauri::command]
pub async fn subtree_pull(
    state: State<'_>,
    repo_id: RepoId,
    prefix: RepoPath,
    repository: RemoteUrl,
    reference: Revision,
    options: Option<SubtreeOptions>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "subtree_pull")
        .reaching(Reach::Url(repository.to_string()))
        .op(op_id)
        .undoable(changing("subtreePull", &prefix))
        .run(|git| async move {
            subtree::pull(&git, &prefix, &repository, &reference, &options).await
        })
        .await
}

#[tauri::command]
pub async fn subtree_merge(
    state: State<'_>,
    repo_id: RepoId,
    prefix: RepoPath,
    commit: Revision,
    options: Option<SubtreeOptions>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "subtree_merge")
        .op(op_id)
        .undoable(changing("subtreeMerge", &prefix))
        .run(|git| async move { subtree::merge(&git, &prefix, &commit, &options).await })
        .await
}

/// Publishes: what reaches the server cannot be undone.
#[tauri::command]
pub async fn subtree_push(
    state: State<'_>,
    repo_id: RepoId,
    prefix: RepoPath,
    repository: RemoteUrl,
    branch: BranchName,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "subtree_push")
        .reaching(Reach::Url(repository.to_string()))
        .op(op_id)
        .run(|git| async move { subtree::push(&git, &prefix, &repository, &branch).await })
        .await
}

/// Returns the id of the last commit of the extracted history.
#[tauri::command]
pub async fn subtree_split(
    state: State<'_>,
    repo_id: RepoId,
    prefix: RepoPath,
    branch: Option<BranchName>,
    op_id: Option<OpId>,
) -> AppResult<String> {
    state
        .write(&repo_id, "subtree_split")
        .op(op_id)
        .run(|git| async move { subtree::split(&git, &prefix, branch.as_ref()).await })
        .await
}
