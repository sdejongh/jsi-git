//! Tracked files, the flags of the index, and ignore rules.

use git_core::{
    RepoPath,
    file_ops::{self, IndexFlags, RemoveOptions},
    ignore::{self, IgnoreExplanation, IgnoreFile, IgnorePattern},
    undo::{AtRisk, SnapshotRequest},
};

use super::State;
use crate::{error::AppResult, ids::RepoId};

/// Renames or moves a tracked file or directory. With `force`, replaces an existing one.
#[tauri::command]
pub async fn file_rename(
    state: State<'_>,
    repo_id: RepoId,
    from: RepoPath,
    to: RepoPath,
    force: bool,
) -> AppResult<()> {
    let at_risk = AtRisk::Paths(vec![from.clone(), to.clone()]);
    let request = SnapshotRequest::worktree("fileRename")
        .at_risk(at_risk)
        .detail(from.display());
    state
        .write(&repo_id, "file_rename")
        .undoable(request)
        .run(|git| async move { file_ops::rename_path(&git, &from, &to, force).await })
        .await
}

/// Removes tracked files, or only stops tracking them.
#[tauri::command]
pub async fn file_remove(
    state: State<'_>,
    repo_id: RepoId,
    paths: Vec<RepoPath>,
    options: Option<RemoveOptions>,
) -> AppResult<()> {
    let options = options.unwrap_or_default();
    let request = SnapshotRequest::worktree("fileRemove").at_risk(AtRisk::Paths(paths.clone()));
    state
        .write(&repo_id, "file_remove")
        .undoable(request)
        .run(|git| async move { file_ops::remove_paths(&git, &paths, &options).await })
        .await
}

/// Announces untracked files to git, so that their content appears in the differences.
#[tauri::command]
pub async fn file_intent_to_add(
    state: State<'_>,
    repo_id: RepoId,
    paths: Vec<RepoPath>,
) -> AppResult<()> {
    state
        .write(&repo_id, "file_intent_to_add")
        .run(|git| async move { file_ops::intent_to_add(&git, &paths).await })
        .await
}

/// The files with one of the flags below.
#[tauri::command]
pub async fn file_flags(state: State<'_>, repo_id: RepoId) -> AppResult<Vec<IndexFlags>> {
    state
        .read(&repo_id, "file_flags")
        .run(|git| async move { file_ops::flagged_files(&git).await })
        .await
}

/// Changes the flags that are given.
#[tauri::command]
pub async fn file_set_flags(
    state: State<'_>,
    repo_id: RepoId,
    paths: Vec<RepoPath>,
    assume_unchanged: Option<bool>,
    skip_worktree: Option<bool>,
) -> AppResult<()> {
    state
        .write(&repo_id, "file_set_flags")
        .run(|git| async move {
            if let Some(on) = assume_unchanged {
                file_ops::set_assume_unchanged(&git, &paths, on).await?;
            }
            if let Some(on) = skip_worktree {
                file_ops::set_skip_worktree(&git, &paths, on).await?;
            }
            Ok(())
        })
        .await
}

/// Adds a rule to an ignore file. Returns `false` if it was there already.
#[tauri::command]
pub async fn ignore_add(
    state: State<'_>,
    repo_id: RepoId,
    file: IgnoreFile,
    pattern: IgnorePattern,
) -> AppResult<bool> {
    state
        .write(&repo_id, "ignore_add")
        .run(|git| async move { ignore::add_pattern(&git, &file, &pattern).await })
        .await
}

/// Tells which rule ignores each path.
#[tauri::command]
pub async fn ignore_explain(
    state: State<'_>,
    repo_id: RepoId,
    paths: Vec<RepoPath>,
) -> AppResult<Vec<IgnoreExplanation>> {
    state
        .read(&repo_id, "ignore_explain")
        .run(|git| async move { ignore::explain(&git, &paths).await })
        .await
}
