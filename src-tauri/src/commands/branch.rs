//! Branches, tags and remotes.

use git_core::{
    refs::{self, LocalBranch, Remote, RemoteBranch, Tag},
    validate::Revision,
};
use serde::Serialize;
use ts_rs::TS;

use super::State;
use crate::{error::AppResult, ids::RepoId};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BranchList {
    pub local: Vec<LocalBranch>,
    pub remote: Vec<RemoteBranch>,
}

#[tauri::command]
pub async fn branch_list(state: State<'_>, repo_id: RepoId) -> AppResult<BranchList> {
    state
        .read(&repo_id, "branch_list")
        .run(|git| async move {
            let lists = tokio::try_join!(refs::local_branches(&git), refs::remote_branches(&git));
            lists.map(|(local, remote)| BranchList { local, remote })
        })
        .await
}

/// Full names of the branches, local and remote, that `into` contains.
#[tauri::command]
pub async fn branch_list_merged(
    state: State<'_>,
    repo_id: RepoId,
    into: Revision,
) -> AppResult<Vec<String>> {
    state
        .read(&repo_id, "branch_list_merged")
        .run(|git| async move { refs::merged_branches(&git, &into).await })
        .await
}

#[tauri::command]
pub async fn tag_list(state: State<'_>, repo_id: RepoId) -> AppResult<Vec<Tag>> {
    state
        .read(&repo_id, "tag_list")
        .run(|git| async move { refs::tags(&git).await })
        .await
}

#[tauri::command]
pub async fn remote_list(state: State<'_>, repo_id: RepoId) -> AppResult<Vec<Remote>> {
    state
        .read(&repo_id, "remote_list")
        .run(|git| async move { refs::remotes(&git).await })
        .await
}
