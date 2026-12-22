//! What the app stored in the keyring of the system. Secrets themselves are never returned.

use super::State;
use crate::{
    error::{AppError, AppResult},
    secrets::StoredCredential,
};

/// `null` if the keyring can be used, otherwise why it cannot.
#[tauri::command]
pub async fn credential_status(state: State<'_>) -> AppResult<Option<AppError>> {
    Ok(state.vault.check().await.err())
}

#[tauri::command]
pub async fn credential_list(state: State<'_>) -> AppResult<Vec<StoredCredential>> {
    Ok(state.vault.list())
}

#[tauri::command]
pub async fn credential_forget(state: State<'_>, credential: StoredCredential) -> AppResult<()> {
    state.vault.forget(&credential).await
}
