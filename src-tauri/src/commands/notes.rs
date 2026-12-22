//! Notes on commits. What replaces or removes notes can be undone.

use git_core::{
    notes::{self, NoteRef, NotesConflict, NotesMergeStrategy, NotesNamespaces, NotesRef},
    undo::SnapshotRequest,
    validate::Revision,
};

use super::{State, require_confirmation};
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
    state::AppState,
};

#[tauri::command]
pub async fn notes_namespaces(state: State<'_>, repo_id: RepoId) -> AppResult<NotesNamespaces> {
    state
        .read(&repo_id, "notes_namespaces")
        .run(|git| async move { notes::namespaces(&git).await })
        .await
}

#[tauri::command]
pub async fn notes_list(
    state: State<'_>,
    repo_id: RepoId,
    namespace: Option<NotesRef>,
) -> AppResult<Vec<NoteRef>> {
    state
        .read(&repo_id, "notes_list")
        .run(|git| async move { notes::list(&git, namespace.as_ref()).await })
        .await
}

#[tauri::command]
pub async fn notes_show(
    state: State<'_>,
    repo_id: RepoId,
    namespace: Option<NotesRef>,
    object: Revision,
) -> AppResult<Option<String>> {
    state
        .read(&repo_id, "notes_show")
        .run(|git| async move { notes::show(&git, namespace.as_ref(), &object).await })
        .await
}

/// A restore point of the notes ref that will change.
async fn changing(
    state: &AppState,
    repo_id: &RepoId,
    namespace: Option<&NotesRef>,
    operation: &str,
) -> AppResult<SnapshotRequest> {
    let name = match namespace {
        Some(namespace) => namespace.as_str().to_owned(),
        None => {
            state
                .read(repo_id, "notes_namespaces")
                .run(|git| async move { Ok(notes::namespaces(&git).await?.default_ref) })
                .await?
        }
    };
    Ok(SnapshotRequest::refs(operation, [name]))
}

/// Creates or replaces a note. An empty text removes it.
#[tauri::command]
pub async fn notes_set(
    state: State<'_>,
    repo_id: RepoId,
    namespace: Option<NotesRef>,
    object: Revision,
    text: String,
) -> AppResult<()> {
    let request = changing(&state, &repo_id, namespace.as_ref(), "notesSet").await?;
    state
        .write(&repo_id, "notes_set")
        .undoable(request)
        .run(|git| async move { notes::set(&git, namespace.as_ref(), &object, &text).await })
        .await
}

#[tauri::command]
pub async fn notes_append(
    state: State<'_>,
    repo_id: RepoId,
    namespace: Option<NotesRef>,
    object: Revision,
    text: String,
) -> AppResult<()> {
    let request = changing(&state, &repo_id, namespace.as_ref(), "notesAppend").await?;
    state
        .write(&repo_id, "notes_append")
        .undoable(request)
        .run(|git| async move { notes::append(&git, namespace.as_ref(), &object, &text).await })
        .await
}

#[tauri::command]
pub async fn notes_remove(
    state: State<'_>,
    repo_id: RepoId,
    namespace: Option<NotesRef>,
    object: Revision,
) -> AppResult<()> {
    let request = changing(&state, &repo_id, namespace.as_ref(), "notesRemove").await?;
    state
        .write(&repo_id, "notes_remove")
        .undoable(request)
        .run(|git| async move { notes::remove(&git, namespace.as_ref(), &object).await })
        .await
}

#[tauri::command]
pub async fn notes_copy(
    state: State<'_>,
    repo_id: RepoId,
    namespace: Option<NotesRef>,
    from: Revision,
    to: Revision,
    force: bool,
) -> AppResult<()> {
    let request = changing(&state, &repo_id, namespace.as_ref(), "notesCopy").await?;
    state
        .write(&repo_id, "notes_copy")
        .undoable(request)
        .run(|git| async move { notes::copy(&git, namespace.as_ref(), &from, &to, force).await })
        .await
}

/// Removes the notes of objects that no longer exist.
#[tauri::command]
pub async fn notes_prune(
    state: State<'_>,
    repo_id: RepoId,
    namespace: Option<NotesRef>,
) -> AppResult<()> {
    let request = changing(&state, &repo_id, namespace.as_ref(), "notesPrune").await?;
    state
        .write(&repo_id, "notes_prune")
        .undoable(request)
        .run(|git| async move { notes::prune(&git, namespace.as_ref()).await })
        .await
}

/// Returns the conflicts: resolve them then commit, or abort.
#[tauri::command]
pub async fn notes_merge(
    state: State<'_>,
    repo_id: RepoId,
    namespace: Option<NotesRef>,
    source: NotesRef,
    strategy: NotesMergeStrategy,
    op_id: Option<OpId>,
) -> AppResult<Vec<NotesConflict>> {
    let request = changing(&state, &repo_id, namespace.as_ref(), "notesMerge").await?;
    state
        .write(&repo_id, "notes_merge")
        .op(op_id)
        .undoable(request)
        .run(|git| async move { notes::merge(&git, namespace.as_ref(), &source, strategy).await })
        .await
}

#[tauri::command]
pub async fn notes_merge_conflicts(
    state: State<'_>,
    repo_id: RepoId,
) -> AppResult<Vec<NotesConflict>> {
    state
        .read(&repo_id, "notes_merge_conflicts")
        .run(|git| async move { notes::merge_conflicts(&git).await })
        .await
}

#[tauri::command]
pub async fn notes_resolve_conflict(
    state: State<'_>,
    repo_id: RepoId,
    object: Revision,
    content: String,
) -> AppResult<()> {
    state
        .write(&repo_id, "notes_resolve_conflict")
        .run(|git| async move { notes::resolve_conflict(&git, &object, &content).await })
        .await
}

/// Can be undone, as a merge without conflict.
#[tauri::command]
pub async fn notes_commit_merge(state: State<'_>, repo_id: RepoId) -> AppResult<()> {
    let namespace = state
        .read(&repo_id, "notes_merge_conflicts")
        .run(|git| async move { notes::merge_target(&git).await })
        .await?;
    state
        .write(&repo_id, "notes_commit_merge")
        .undoable(SnapshotRequest::refs("notesMerge", [namespace]))
        .run(|git| async move { notes::commit_merge(&git).await })
        .await
}

/// The resolutions are lost for good: needs `confirmed`.
#[tauri::command]
pub async fn notes_abort_merge(
    state: State<'_>,
    repo_id: RepoId,
    confirmed: Option<bool>,
) -> AppResult<()> {
    require_confirmation(confirmed, "abandoning the resolutions of notes")?;
    state
        .write(&repo_id, "notes_abort_merge")
        .run(|git| async move { notes::abort_merge(&git).await })
        .await
}
