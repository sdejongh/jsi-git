//! Operations in progress. They are announced with `op:state` and `op:progress`.

use super::State;
use crate::{error::AppResult, ids::OpId, operations::OpInfo};

#[tauri::command]
pub async fn op_list(state: State<'_>) -> AppResult<Vec<OpInfo>> {
    Ok(state.operations.list())
}

/// Asks an operation to stop. The command that started it then fails with `cancelled`.
#[tauri::command]
pub async fn op_cancel(state: State<'_>, op_id: OpId) -> AppResult<()> {
    state.operations.cancel(&op_id);
    Ok(())
}
