//! Files in conflict. What overwrites a file can be undone.

use git_core::{
    RepoPath,
    conflict::{
        self, ConflictDetail, ConflictSide, ConflictStyle, ConflictedFile, MergeToolName,
        MergeTools, RegionChoice, RerereStatus,
    },
    undo::{AtRisk, SnapshotRequest},
};

use super::State;
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
};

fn changing(operation: &str, paths: &[RepoPath]) -> SnapshotRequest {
    let request = SnapshotRequest::worktree(operation).at_risk(AtRisk::Paths(paths.to_vec()));
    match paths {
        [path] => request.detail(path.display()),
        _ => request,
    }
}

#[tauri::command]
pub async fn conflict_list(state: State<'_>, repo_id: RepoId) -> AppResult<Vec<ConflictedFile>> {
    state
        .read(&repo_id, "conflict_list")
        .run(|git| async move { conflict::list(&git).await })
        .await
}

#[tauri::command]
pub async fn conflict_read(
    state: State<'_>,
    repo_id: RepoId,
    path: RepoPath,
) -> AppResult<ConflictDetail> {
    state
        .read(&repo_id, "conflict_read")
        .run(|git| async move { conflict::read(&git, &path).await })
        .await
}

/// The bytes of one version, `null` if the file does not exist on that side.
#[tauri::command]
pub async fn conflict_read_version(
    state: State<'_>,
    repo_id: RepoId,
    path: RepoPath,
    side: ConflictSide,
) -> AppResult<Option<Vec<u8>>> {
    state
        .read(&repo_id, "conflict_read_version")
        .run(|git| async move { conflict::read_version(&git, &path, side).await })
        .await
}

#[tauri::command]
pub async fn conflict_resolve_with_side(
    state: State<'_>,
    repo_id: RepoId,
    paths: Vec<RepoPath>,
    side: ConflictSide,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "conflict_resolve_with_side")
        .op(op_id)
        .undoable(changing("conflictResolve", &paths))
        .run(|git| async move { conflict::resolve_with_side(&git, &paths, side).await })
        .await
}

/// Returns how many conflicts remain in the file. Fails with `staleDiff` if it changed.
#[tauri::command]
pub async fn conflict_resolve_regions(
    state: State<'_>,
    repo_id: RepoId,
    path: RepoPath,
    fingerprint: String,
    choices: Vec<RegionChoice>,
    op_id: Option<OpId>,
) -> AppResult<u32> {
    state
        .write(&repo_id, "conflict_resolve_regions")
        .op(op_id)
        .undoable(changing("conflictResolve", std::slice::from_ref(&path)))
        .run(|git| async move {
            conflict::resolve_regions(&git, &path, &fingerprint, &choices).await
        })
        .await
}

#[tauri::command]
pub async fn conflict_resolve_with_text(
    state: State<'_>,
    repo_id: RepoId,
    path: RepoPath,
    fingerprint: String,
    text: String,
    resolved: bool,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "conflict_resolve_with_text")
        .op(op_id)
        .undoable(changing("conflictResolve", std::slice::from_ref(&path)))
        .run(|git| async move {
            conflict::resolve_with_text(&git, &path, &fingerprint, &text, resolved).await
        })
        .await
}

#[tauri::command]
pub async fn conflict_mark_resolved(
    state: State<'_>,
    repo_id: RepoId,
    paths: Vec<RepoPath>,
    allow_markers: bool,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "conflict_mark_resolved")
        .op(op_id)
        .undoable(changing("conflictMarkResolved", &paths))
        .run(|git| async move { conflict::mark_resolved(&git, &paths, allow_markers).await })
        .await
}

/// Puts resolved files back in conflict, without changing them.
#[tauri::command]
pub async fn conflict_mark_unresolved(
    state: State<'_>,
    repo_id: RepoId,
    paths: Vec<RepoPath>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "conflict_mark_unresolved")
        .op(op_id)
        .run(|git| async move { conflict::mark_unresolved(&git, &paths).await })
        .await
}

/// Puts files back as the operation left them.
#[tauri::command]
pub async fn conflict_restore(
    state: State<'_>,
    repo_id: RepoId,
    paths: Vec<RepoPath>,
    style: Option<ConflictStyle>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "conflict_restore")
        .op(op_id)
        .undoable(changing("conflictRestore", &paths))
        .run(|git| async move { conflict::restore_conflict(&git, &paths, style).await })
        .await
}

#[tauri::command]
pub async fn conflict_merge_tools(state: State<'_>, repo_id: RepoId) -> AppResult<MergeTools> {
    state
        .read(&repo_id, "conflict_merge_tools")
        .run(|git| async move { conflict::merge_tools(&git).await })
        .await
}

/// Opens an external tool and waits until it is closed; cancel to close it. Returns whether the
/// conflict is resolved.
#[tauri::command]
pub async fn conflict_run_merge_tool(
    state: State<'_>,
    repo_id: RepoId,
    path: RepoPath,
    tool: Option<MergeToolName>,
    op_id: Option<OpId>,
) -> AppResult<bool> {
    state
        .write(&repo_id, "conflict_run_merge_tool")
        .op(op_id)
        .undoable(changing("conflictMergeTool", std::slice::from_ref(&path)))
        .run(|git| async move { conflict::run_merge_tool(&git, &path, tool.as_ref()).await })
        .await
}

#[tauri::command]
pub async fn conflict_rerere_status(state: State<'_>, repo_id: RepoId) -> AppResult<RerereStatus> {
    state
        .read(&repo_id, "conflict_rerere_status")
        .run(|git| async move { conflict::rerere_status(&git).await })
        .await
}

#[tauri::command]
pub async fn conflict_set_rerere_enabled(
    state: State<'_>,
    repo_id: RepoId,
    enabled: bool,
    auto_update: bool,
) -> AppResult<()> {
    state
        .write(&repo_id, "conflict_set_rerere_enabled")
        .run(|git| async move { conflict::set_rerere_enabled(&git, enabled, auto_update).await })
        .await
}

#[tauri::command]
pub async fn conflict_forget_resolutions(
    state: State<'_>,
    repo_id: RepoId,
    paths: Vec<RepoPath>,
) -> AppResult<()> {
    state
        .write(&repo_id, "conflict_forget_resolutions")
        .run(|git| async move { conflict::forget_resolutions(&git, &paths).await })
        .await
}
