//! Order of the tabs. `repo_open` and `repo_close` open and close them.

use super::State;
use crate::{error::AppResult, ids::RepoId};

/// Moves a tab before another one, or at the end.
#[tauri::command]
pub async fn tab_move(
    state: State<'_>,
    repo_id: RepoId,
    before_id: Option<RepoId>,
) -> AppResult<()> {
    state.registry.move_tab(&repo_id, before_id.as_ref())?;
    state.registry_changed();
    Ok(())
}
