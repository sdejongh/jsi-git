//! Replacement refs. Every change can be undone.

use git_core::{
    plumbing,
    replace::{self, Replacement},
    undo::SnapshotRequest,
    validate::Revision,
};

use super::State;
use crate::{error::AppResult, ids::RepoId, state::AppState};

#[tauri::command]
pub async fn replace_list(state: State<'_>, repo_id: RepoId) -> AppResult<Vec<Replacement>> {
    state
        .read(&repo_id, "replace_list")
        .run(|git| async move { replace::list(&git).await })
        .await
}

/// A restore point of the replacement ref of an object.
async fn changing(
    state: &AppState,
    repo_id: &RepoId,
    object: &Revision,
    operation: &str,
) -> AppResult<SnapshotRequest> {
    let oid = state
        .read(repo_id, "replace_list")
        .run(|git| async move { Ok(plumbing::evaluate(&git, object).await?.oid) })
        .await?;
    let request = SnapshotRequest::refs(operation, [format!("refs/replace/{oid}")]);
    Ok(request.detail(oid))
}

#[tauri::command]
pub async fn replace_create(
    state: State<'_>,
    repo_id: RepoId,
    object: Revision,
    replacement: Revision,
    force: bool,
) -> AppResult<()> {
    let request = changing(&state, &repo_id, &object, "replaceCreate").await?;
    state
        .write(&repo_id, "replace_create")
        .undoable(request)
        .run(|git| async move { replace::create(&git, &object, &replacement, force).await })
        .await
}

/// Gives a commit other parents.
#[tauri::command]
pub async fn replace_graft(
    state: State<'_>,
    repo_id: RepoId,
    commit: Revision,
    parents: Vec<Revision>,
    force: bool,
) -> AppResult<()> {
    let request = changing(&state, &repo_id, &commit, "replaceGraft").await?;
    state
        .write(&repo_id, "replace_graft")
        .undoable(request)
        .run(|git| async move { replace::graft(&git, &commit, &parents, force).await })
        .await
}

/// Replaces an object by `content`, the raw object. Returns the id of the new one.
#[tauri::command]
pub async fn replace_edit(
    state: State<'_>,
    repo_id: RepoId,
    object: Revision,
    content: String,
    force: bool,
) -> AppResult<String> {
    let request = changing(&state, &repo_id, &object, "replaceEdit").await?;
    state
        .write(&repo_id, "replace_edit")
        .undoable(request)
        .run(|git| async move { replace::edit(&git, &object, content.into_bytes(), force).await })
        .await
}

#[tauri::command]
pub async fn replace_delete(
    state: State<'_>,
    repo_id: RepoId,
    original: Revision,
) -> AppResult<()> {
    let request = changing(&state, &repo_id, &original, "replaceDelete").await?;
    state
        .write(&repo_id, "replace_delete")
        .undoable(request)
        .run(|git| async move { replace::delete(&git, &original).await })
        .await
}

/// Turns the obsolete grafts file into replacement refs.
#[tauri::command]
pub async fn replace_convert_grafts(state: State<'_>, repo_id: RepoId) -> AppResult<()> {
    state
        .write(&repo_id, "replace_convert_grafts")
        .undoable(SnapshotRequest::refs(
            "replaceConvertGrafts",
            ["refs/replace/"],
        ))
        .run(|git| async move { replace::convert_graft_file(&git).await })
        .await
}
