//! Repositories of a platform.

use forge::{ForkOptions, Listing, NewRepository, Owner, Page, RepoQuery, RepoRef, Repository};

use crate::{
    commands::{State, require_confirmation},
    error::AppResult,
};

#[tauri::command]
pub async fn forge_repositories(
    state: State<'_>,
    account_id: String,
    query: RepoQuery,
) -> AppResult<Page<Repository>> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.list_repositories(&query).await?)
}

/// Organisations and groups in which the user may create repositories.
#[tauri::command]
pub async fn forge_owners(state: State<'_>, account_id: String) -> AppResult<Listing<Owner>> {
    Ok(state.forge(&account_id).await?.list_owners().await?)
}

#[tauri::command]
pub async fn forge_repository(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
) -> AppResult<Repository> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.get_repository(&repo).await?)
}

/// Needs `confirmed` for a public repository: others can copy it before it is made private again.
#[tauri::command]
pub async fn forge_create_repository(
    state: State<'_>,
    account_id: String,
    new: NewRepository,
    confirmed: Option<bool>,
) -> AppResult<Repository> {
    if new.visibility == forge::Visibility::Public {
        require_confirmation(confirmed, "publishing to everyone")?;
    }
    let forge = state.forge(&account_id).await?;
    Ok(forge.create_repository(&new).await?)
}

#[tauri::command]
pub async fn forge_fork(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    options: ForkOptions,
) -> AppResult<Repository> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.fork_repository(&repo, &options).await?)
}
