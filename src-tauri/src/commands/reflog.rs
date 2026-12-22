//! Reflogs, and the commits nothing leads to any more.

use git_core::{
    reflog::{self, ExpireOptions, LostCommit, ReflogEntry},
    validate::{BranchName, FullRefName, Revision},
};

use super::{State, require_confirmation};
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
};

#[tauri::command]
pub async fn reflog_entries(
    state: State<'_>,
    repo_id: RepoId,
    reference: Option<FullRefName>,
    skip: Option<u32>,
    limit: Option<u32>,
) -> AppResult<Vec<ReflogEntry>> {
    let skip = skip.unwrap_or_default();
    let limit = limit.unwrap_or(200).min(5000);
    state
        .read(&repo_id, "reflog_entries")
        .run(|git| async move { reflog::entries(&git, reference.as_ref(), skip, limit).await })
        .await
}

/// Long on a large repository.
#[tauri::command]
pub async fn reflog_lost_commits(
    state: State<'_>,
    repo_id: RepoId,
    limit: Option<u32>,
    op_id: Option<OpId>,
) -> AppResult<Vec<LostCommit>> {
    let limit = limit.unwrap_or(500).min(5000);
    state
        .read(&repo_id, "reflog_lost_commits")
        .op(op_id)
        .run(|git| async move { reflog::lost_commits(&git, limit).await })
        .await
}

/// Creates a branch on a commit.
#[tauri::command]
pub async fn reflog_recover(
    state: State<'_>,
    repo_id: RepoId,
    commit: Revision,
    branch: BranchName,
) -> AppResult<()> {
    state
        .write(&repo_id, "reflog_recover")
        .run(|git| async move { reflog::recover(&git, &commit, &branch).await })
        .await
}

/// Removes old entries, for good: needs `confirmed`.
#[tauri::command]
pub async fn reflog_expire(
    state: State<'_>,
    repo_id: RepoId,
    options: Option<ExpireOptions>,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    require_confirmation(confirmed, "expiring reflog entries")?;
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "reflog_expire")
        .op(op_id)
        .run(|git| async move { reflog::expire(&git, &options).await })
        .await
}

#[tauri::command]
pub async fn reflog_delete_entry(
    state: State<'_>,
    repo_id: RepoId,
    reference: Option<FullRefName>,
    index: u32,
    confirmed: Option<bool>,
) -> AppResult<()> {
    require_confirmation(confirmed, "deleting a reflog entry")?;
    state
        .write(&repo_id, "reflog_delete_entry")
        .run(|git| async move { reflog::delete_entry(&git, reference.as_ref(), index).await })
        .await
}
