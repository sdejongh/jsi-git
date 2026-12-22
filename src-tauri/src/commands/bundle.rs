//! Bundles: history in one file.

use git_core::{
    bundle::{self, BundleContent, BundleInfo, BundleRefspec},
    files::DiskPath,
    undo::SnapshotRequest,
};

use super::{State, require_confirmation};
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
};

/// Replacing an existing file cannot be undone: it needs `confirmed`.
#[tauri::command]
pub async fn bundle_create(
    state: State<'_>,
    repo_id: RepoId,
    file: DiskPath,
    content: Option<BundleContent>,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    if file.as_path().exists() {
        require_confirmation(confirmed, "replacing a file")?;
    }
    let content = content.unwrap_or_default();
    state
        .write(&repo_id, "bundle_create")
        .op(op_id)
        .run(|git| async move { bundle::create(&git, file.as_path(), &content).await })
        .await
}

#[tauri::command]
pub async fn bundle_verify(
    state: State<'_>,
    repo_id: RepoId,
    file: DiskPath,
) -> AppResult<BundleInfo> {
    state
        .read(&repo_id, "bundle_verify")
        .run(|git| async move { bundle::verify(&git, file.as_path()).await })
        .await
}

/// Fetches refs of a bundle into local ones; can be undone.
#[tauri::command]
pub async fn bundle_fetch(
    state: State<'_>,
    repo_id: RepoId,
    file: DiskPath,
    refspecs: Vec<BundleRefspec>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let destinations = refspecs
        .iter()
        .map(|refspec| refspec.destination.as_str().to_owned());
    let request = SnapshotRequest::refs("bundleFetch", destinations);
    state
        .write(&repo_id, "bundle_fetch")
        .op(op_id)
        .undoable(request)
        .run(|git| async move { bundle::fetch(&git, file.as_path(), &refspecs).await })
        .await
}
