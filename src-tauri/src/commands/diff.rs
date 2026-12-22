use git_core::{
    RepoPath,
    diff::{self, DiffOptions, DiffTarget, FileChange, FileDiff},
};

use super::State;
use crate::{error::AppResult, ids::RepoId};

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
