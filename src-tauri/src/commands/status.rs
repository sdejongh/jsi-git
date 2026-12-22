use git_core::{
    repo::{self, Operation},
    status::{Status, StatusOptions, status},
};

use super::State;
use crate::{error::AppResult, ids::RepoId};

/// The current branch and the changed files.
#[tauri::command]
pub async fn status_get(
    state: State<'_>,
    repo_id: RepoId,
    options: Option<StatusOptions>,
) -> AppResult<Status> {
    let options = options.unwrap_or_default();
    state
        .read(&repo_id, "status_get")
        .run(|git| async move { status(&git, &options).await })
        .await
}

/// Merges, rebases... in progress. There can be several, such as a cherry-pick during a rebase.
#[tauri::command]
pub async fn operation_list(state: State<'_>, repo_id: RepoId) -> AppResult<Vec<Operation>> {
    state
        .read(&repo_id, "operation_list")
        .run(|git| async move { repo::operations(&git).await })
        .await
}
