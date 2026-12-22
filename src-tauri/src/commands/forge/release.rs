//! Releases.

use forge::{NewRelease, Page, Release, RepoRef};

use crate::{commands::State, error::AppResult};

#[tauri::command]
pub async fn forge_releases(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    cursor: Option<String>,
) -> AppResult<Page<Release>> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.list_releases(&repo, cursor.as_deref()).await?)
}

#[tauri::command]
pub async fn forge_create_release(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    new: NewRelease,
) -> AppResult<Release> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.create_release(&repo, &new).await?)
}
