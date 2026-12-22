//! Groups of repositories. Changes are announced with `registry:changed`.

use super::State;
use crate::{error::AppResult, ids::GroupId, registry::RepoGroup};

#[tauri::command]
pub async fn group_create(state: State<'_>, name: String) -> AppResult<RepoGroup> {
    let group = state.registry.create_group(&name)?;
    state.registry_changed();
    Ok(group)
}

#[tauri::command]
pub async fn group_rename(state: State<'_>, group_id: GroupId, name: String) -> AppResult<()> {
    state.registry.update_group(&group_id, Some(&name), None)?;
    state.registry_changed();
    Ok(())
}

#[tauri::command]
pub async fn group_set_collapsed(
    state: State<'_>,
    group_id: GroupId,
    collapsed: bool,
) -> AppResult<()> {
    state
        .registry
        .update_group(&group_id, None, Some(collapsed))?;
    state.registry_changed();
    Ok(())
}

/// Moves a group before another one, or at the end.
#[tauri::command]
pub async fn group_move(
    state: State<'_>,
    group_id: GroupId,
    before_id: Option<GroupId>,
) -> AppResult<()> {
    state.registry.move_group(&group_id, before_id.as_ref())?;
    state.registry_changed();
    Ok(())
}

/// Its repositories stay in the list, without a group.
#[tauri::command]
pub async fn group_delete(state: State<'_>, group_id: GroupId) -> AppResult<()> {
    state.registry.delete_group(&group_id)?;
    state.registry_changed();
    Ok(())
}
