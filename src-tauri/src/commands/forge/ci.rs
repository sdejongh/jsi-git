//! Continuous integration: what ran on commits.

use forge::{CiJob, CiRun, CommitStatus, Listing, Page, RepoRef, RerunTarget, RunFilter};

use crate::{commands::State, error::AppResult};

#[tauri::command]
pub async fn forge_commit_status(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    sha: String,
) -> AppResult<CommitStatus> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.commit_status(&repo, &sha).await?)
}

#[tauri::command]
pub async fn forge_ci_runs(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    filter: RunFilter,
) -> AppResult<Page<CiRun>> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.list_ci_runs(&repo, &filter).await?)
}

#[tauri::command]
pub async fn forge_ci_jobs(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    run_id: u64,
) -> AppResult<Listing<CiJob>> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.list_ci_jobs(&repo, run_id).await?)
}

#[tauri::command]
pub async fn forge_rerun(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    target: RerunTarget,
) -> AppResult<()> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.rerun_ci(&repo, target).await?)
}
