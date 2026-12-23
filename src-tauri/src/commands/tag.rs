use git_core::{
    refs::{self, Tag},
    sync::PushResult,
    tag::{self, CreateTagOptions, TagDetail, TagVerification},
    undo::SnapshotRequest,
    validate::{RemoteName, TagName},
};

use super::{State, require_confirmation};
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
    prompt::binding::Reach,
};

#[tauri::command]
pub async fn tag_list(state: State<'_>, repo_id: RepoId) -> AppResult<Vec<Tag>> {
    state
        .read(&repo_id, "tag_list")
        .run(|git| async move { refs::tags(&git).await })
        .await
}

#[tauri::command]
pub async fn tag_detail(state: State<'_>, repo_id: RepoId, name: TagName) -> AppResult<TagDetail> {
    state
        .read(&repo_id, "tag_detail")
        .run(|git| async move { tag::tag_detail(&git, &name).await })
        .await
}

#[tauri::command]
pub async fn tag_verify(
    state: State<'_>,
    repo_id: RepoId,
    name: TagName,
) -> AppResult<TagVerification> {
    state
        .read(&repo_id, "tag_verify")
        .run(|git| async move { tag::verify_tag(&git, &name).await })
        .await
}

/// Can ask for the passphrase of the signing key.
#[tauri::command]
pub async fn tag_create(
    state: State<'_>,
    repo_id: RepoId,
    name: TagName,
    options: Option<CreateTagOptions>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let options = options.unwrap_or_default();
    let mut job = state.write(&repo_id, "tag_create").op(op_id);
    if options.force {
        job = job.undoable(changing("tagCreate", &name));
    }
    job.run(|git| async move { tag::create_tag(&git, &name, &options).await })
        .await
}

#[tauri::command]
pub async fn tag_delete(state: State<'_>, repo_id: RepoId, name: TagName) -> AppResult<()> {
    state
        .write(&repo_id, "tag_delete")
        .undoable(changing("tagDelete", &name))
        .run(|git| async move { tag::delete_tag(&git, &name).await.map(|_| ()) })
        .await
}

/// Publishes tags. Tags that the server refuses are in the result. With `force`, cannot be undone:
/// needs `confirmed`.
#[tauri::command]
pub async fn tag_push(
    state: State<'_>,
    repo_id: RepoId,
    remote: RemoteName,
    names: Vec<TagName>,
    force: bool,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<PushResult> {
    if force {
        require_confirmation(confirmed, "replacing tags of the server")?;
    }
    state
        .write(&repo_id, "tag_push")
        .reaching(Reach::Remote(remote.to_string()))
        .op(op_id)
        .run(|git| async move { tag::push_tags(&git, &remote, &names, force).await })
        .await
}

/// Deletes tags on the server. Cannot be undone: needs `confirmed`.
#[tauri::command]
pub async fn tag_delete_remote(
    state: State<'_>,
    repo_id: RepoId,
    remote: RemoteName,
    names: Vec<TagName>,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<PushResult> {
    require_confirmation(confirmed, "deleting tags of the server")?;
    state
        .write(&repo_id, "tag_delete_remote")
        .reaching(Reach::Remote(remote.to_string()))
        .op(op_id)
        .run(|git| async move { tag::delete_remote_tags(&git, &remote, &names).await })
        .await
}

fn changing(operation: &str, name: &TagName) -> SnapshotRequest {
    SnapshotRequest::refs(operation, [name.full_ref()]).detail(name.as_str())
}
