//! Restore points, taken before the operations that lose something.

use git_core::undo::{self, UndoHistory, UndoId, UndoOutcome, UndoPreview};

use super::State;
use crate::{
    error::{AppError, AppErrorKind, AppResult},
    ids::{OpId, RepoId},
    state::AppState,
};

/// What Undo and Redo would revert, and all the restore points.
#[tauri::command]
pub async fn undo_state(state: State<'_>, repo_id: RepoId) -> AppResult<UndoHistory> {
    state
        .read(&repo_id, "undo_state")
        .run(|git| async move { undo::history(&git).await })
        .await
}

/// What restoring this point would change.
#[tauri::command]
pub async fn undo_preview(
    state: State<'_>,
    repo_id: RepoId,
    undo_id: UndoId,
) -> AppResult<UndoPreview> {
    state
        .read(&repo_id, "undo_preview")
        .run(|git| async move { undo::preview(&git, &undo_id).await })
        .await
}

/// Reverts the last operation. If something changed since, does nothing and returns
/// `changedSince`: ask the user, then call again with `force`.
#[tauri::command]
pub async fn undo_undo(
    state: State<'_>,
    repo_id: RepoId,
    force: bool,
    op_id: Option<OpId>,
) -> AppResult<UndoOutcome> {
    revert(&state, &repo_id, Which::Undo, force, op_id).await
}

/// Reverts the last undo.
#[tauri::command]
pub async fn undo_redo(
    state: State<'_>,
    repo_id: RepoId,
    force: bool,
    op_id: Option<OpId>,
) -> AppResult<UndoOutcome> {
    revert(&state, &repo_id, Which::Redo, force, op_id).await
}

/// Reverts one operation of the history, whatever its position.
#[tauri::command]
pub async fn undo_restore(
    state: State<'_>,
    repo_id: RepoId,
    undo_id: UndoId,
    force: bool,
    op_id: Option<OpId>,
) -> AppResult<UndoOutcome> {
    revert(&state, &repo_id, Which::This(undo_id), force, op_id).await
}

pub enum Which {
    Undo,
    Redo,
    This(UndoId),
}

pub async fn revert(
    state: &AppState,
    repo_id: &RepoId,
    which: Which,
    force: bool,
    op_id: Option<OpId>,
) -> AppResult<UndoOutcome> {
    state
        .write(repo_id, "undo")
        .op(op_id)
        .try_run(|git| async move {
            // Chosen now, when no other operation can add a restore point.
            let id = match which {
                Which::This(id) => Some(id),
                Which::Undo => undo::history(&git).await?.undo.map(|entry| entry.id),
                Which::Redo => undo::history(&git).await?.redo.map(|entry| entry.id),
            };
            let id = id.ok_or_else(|| {
                AppError::new(AppErrorKind::NothingToUndo, "there is nothing to undo")
            })?;
            Ok(undo::undo(&git, &id, force).await?)
        })
        .await
}
