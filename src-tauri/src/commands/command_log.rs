//! The git commands that ran. New ones are announced with `git:command`.

use super::State;
use crate::{command_log::LoggedCommand, error::AppResult, ids::RepoId};

/// The last commands, oldest first, of one repository or of all.
#[tauri::command]
pub async fn command_log_list(
    state: State<'_>,
    repo_id: Option<RepoId>,
) -> AppResult<Vec<LoggedCommand>> {
    Ok(state.commands.list(repo_id.as_ref()))
}

#[tauri::command]
pub async fn command_log_clear(state: State<'_>) -> AppResult<()> {
    state.commands.clear();
    Ok(())
}
