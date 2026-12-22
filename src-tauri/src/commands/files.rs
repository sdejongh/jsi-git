//! Files as they are in any revision. Changes to the files of the worktree are in `file`.

use git_core::{
    RepoPath,
    files::{
        self, ArchiveOptions, BlobContent, DiskPath, FileAttribute, FileList, LastChange,
        SaveOptions, TreeEntry,
    },
    validate::Revision,
};

use super::{State, require_confirmation};
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
};

/// The entries of one directory, the root if not given. Without a revision, those of the worktree.
#[tauri::command]
pub async fn files_tree(
    state: State<'_>,
    repo_id: RepoId,
    revision: Option<Revision>,
    directory: Option<RepoPath>,
) -> AppResult<Vec<TreeEntry>> {
    state
        .read(&repo_id, "files_tree")
        .run(|git| async move {
            match revision {
                Some(revision) => files::tree(&git, &revision, directory.as_ref()).await,
                None => files::worktree_tree(&git, directory.as_ref()).await,
            }
        })
        .await
}

/// The content of a file in a revision, or on disk without one.
#[tauri::command]
pub async fn files_read(
    state: State<'_>,
    repo_id: RepoId,
    revision: Option<Revision>,
    path: RepoPath,
    max_bytes: Option<u32>,
) -> AppResult<BlobContent> {
    state
        .read(&repo_id, "files_read")
        .run(|git| async move {
            match revision {
                Some(revision) => files::read(&git, &revision, &path, max_bytes).await,
                None => files::read_worktree(&git, &path, max_bytes).await,
            }
        })
        .await
}

/// Every file of a revision or of the worktree, to find one by its name. Cut after 50,000.
#[tauri::command]
pub async fn files_list(
    state: State<'_>,
    repo_id: RepoId,
    revision: Option<Revision>,
    op_id: Option<OpId>,
) -> AppResult<FileList> {
    state
        .read(&repo_id, "files_list")
        .op(op_id)
        .run(|git| async move { files::list(&git, revision.as_ref()).await })
        .await
}

/// Writes a version of a file somewhere. Replacing a file cannot be undone: `overwrite` needs
/// `confirmed`.
#[allow(clippy::too_many_arguments)] // Those of the page.
#[tauri::command]
pub async fn files_save(
    state: State<'_>,
    repo_id: RepoId,
    revision: Revision,
    path: RepoPath,
    destination: DiskPath,
    options: Option<SaveOptions>,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let options = options.unwrap_or_default();
    if options.overwrite && destination.as_path().exists() {
        require_confirmation(confirmed, "replacing a file")?;
    }
    state
        .write(&repo_id, "files_save")
        .op(op_id)
        .run(|git| async move { files::save(&git, &revision, &path, &destination, &options).await })
        .await
}

/// The last commit that changed each entry of a directory.
#[tauri::command]
pub async fn files_last_changes(
    state: State<'_>,
    repo_id: RepoId,
    revision: Revision,
    directory: Option<RepoPath>,
    op_id: Option<OpId>,
) -> AppResult<Vec<LastChange>> {
    state
        .read(&repo_id, "files_last_changes")
        .op(op_id)
        .run(|git| async move { files::last_changes(&git, &revision, directory.as_ref()).await })
        .await
}

/// Writes the files of a revision to an archive. Like `files_save` for `overwrite`.
#[tauri::command]
pub async fn files_archive(
    state: State<'_>,
    repo_id: RepoId,
    revision: Revision,
    destination: DiskPath,
    options: ArchiveOptions,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    if options.overwrite && destination.as_path().exists() {
        require_confirmation(confirmed, "replacing a file")?;
    }
    state
        .write(&repo_id, "files_archive")
        .op(op_id)
        .run(|git| async move { files::archive(&git, &revision, &destination, &options).await })
        .await
}

#[tauri::command]
pub async fn files_attributes(
    state: State<'_>,
    repo_id: RepoId,
    paths: Vec<RepoPath>,
    source: Option<Revision>,
) -> AppResult<Vec<FileAttribute>> {
    state
        .read(&repo_id, "files_attributes")
        .run(|git| async move { files::attributes(&git, &paths, source.as_ref()).await })
        .await
}
