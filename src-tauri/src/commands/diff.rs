use git_core::{
    RepoPath,
    diff::{
        self, DiffOptions, DiffSides, DiffTarget, DiffToolName, FileChange, FileDiff, SidesOptions,
    },
};

use super::State;
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
};

/// The files that differ, without their content.
#[tauri::command]
pub async fn diff_files(
    state: State<'_>,
    repo_id: RepoId,
    target: DiffTarget,
    options: Option<DiffOptions>,
) -> AppResult<Vec<FileChange>> {
    let options = options.unwrap_or_default();
    state
        .read(&repo_id, "diff_files")
        .run(|git| async move { diff::files(&git, &target, &options).await })
        .await
}

/// The difference of one file. `null` if there is none.
#[tauri::command]
pub async fn diff_file(
    state: State<'_>,
    repo_id: RepoId,
    target: DiffTarget,
    path: RepoPath,
    original_path: Option<RepoPath>,
    options: Option<DiffOptions>,
) -> AppResult<Option<FileDiff>> {
    let options = options.unwrap_or_default();
    state
        .read(&repo_id, "diff_file")
        .run(|git| async move {
            diff::file(&git, &target, &path, original_path.as_ref(), &options).await
        })
        .await
}

/// Both versions of a file, for images and other binary files. `null` if there is no difference.
#[tauri::command]
pub async fn diff_sides(
    state: State<'_>,
    repo_id: RepoId,
    target: DiffTarget,
    path: RepoPath,
    original_path: Option<RepoPath>,
    options: Option<SidesOptions>,
) -> AppResult<Option<DiffSides>> {
    let options = options.unwrap_or_default();
    state
        .read(&repo_id, "diff_sides")
        .run(|git| async move {
            diff::sides(&git, &target, &path, original_path.as_ref(), &options).await
        })
        .await
}

/// The external diff tool of the configuration.
#[tauri::command]
pub async fn diff_configured_tool(state: State<'_>, repo_id: RepoId) -> AppResult<Option<String>> {
    state
        .read(&repo_id, "diff_configured_tool")
        .run(|git| async move { diff::configured_tool(&git).await })
        .await
}

/// Shows the differences in an external tool, and returns when it is closed; cancel to close it.
#[tauri::command]
pub async fn diff_external(
    state: State<'_>,
    repo_id: RepoId,
    target: DiffTarget,
    paths: Vec<RepoPath>,
    tool: Option<DiffToolName>,
    op_id: OpId,
) -> AppResult<()> {
    state
        .read(&repo_id, "diff_external")
        .op(Some(op_id))
        .run(|git| async move { diff::external(&git, &target, &paths, tool.as_ref()).await })
        .await
}
