//! Stashes are designated by a `StashRef`, with their id: positions change. Those that change the
//! worktree or delete a stash can be undone.

use git_core::{
    diff::DiffOptions,
    stash::{self, StashApplyOutcome, StashDetail, StashEntry, StashPushOptions, StashRef},
    undo::SnapshotRequest,
    validate::{BranchName, FullRefName, Revision},
};

use super::State;
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
};

const STASHES: [&str; 1] = ["refs/stash"];

#[tauri::command]
pub async fn stash_list(state: State<'_>, repo_id: RepoId) -> AppResult<Vec<StashEntry>> {
    state
        .read(&repo_id, "stash_list")
        .run(|git| async move { stash::list(&git).await })
        .await
}

/// The files of a stash. Their content comes from `diff_file`.
#[tauri::command]
pub async fn stash_show(
    state: State<'_>,
    repo_id: RepoId,
    stash: StashRef,
    options: Option<DiffOptions>,
) -> AppResult<StashDetail> {
    let options = options.unwrap_or_default();
    state
        .read(&repo_id, "stash_show")
        .run(|git| async move { stash::show(&git, &stash, &options).await })
        .await
}

/// Returns `null` if there was nothing to stash.
#[tauri::command]
pub async fn stash_push(
    state: State<'_>,
    repo_id: RepoId,
    options: Option<StashPushOptions>,
    op_id: Option<OpId>,
) -> AppResult<Option<StashRef>> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "stash_push")
        .op(op_id)
        .run(|git| async move { stash::push(&git, &options).await })
        .await
}

/// Conflicts are a result, as well as `blocked`, when local files are in the way.
#[tauri::command]
pub async fn stash_apply(
    state: State<'_>,
    repo_id: RepoId,
    stash: StashRef,
    restore_index: bool,
    op_id: Option<OpId>,
) -> AppResult<StashApplyOutcome> {
    state
        .write(&repo_id, "stash_apply")
        .op(op_id)
        .undoable(SnapshotRequest::worktree("stashApply"))
        .run(|git| async move { stash::apply(&git, &stash, restore_index).await })
        .await
}

/// Applies a stash, then deletes it if there was no conflict.
#[tauri::command]
pub async fn stash_pop(
    state: State<'_>,
    repo_id: RepoId,
    stash: StashRef,
    restore_index: bool,
    op_id: Option<OpId>,
) -> AppResult<StashApplyOutcome> {
    state
        .write(&repo_id, "stash_pop")
        .op(op_id)
        .undoable(SnapshotRequest::worktree("stashPop").with_refs(STASHES))
        .run(|git| async move { stash::pop(&git, &stash, restore_index).await })
        .await
}

/// Creates a branch where the stash was made, and applies it there.
#[tauri::command]
pub async fn stash_branch(
    state: State<'_>,
    repo_id: RepoId,
    stash: StashRef,
    name: BranchName,
    op_id: Option<OpId>,
) -> AppResult<StashApplyOutcome> {
    let request = SnapshotRequest::worktree("stashBranch")
        .with_refs(STASHES)
        .with_refs([name.full_ref()])
        .detail(name.as_str());
    state
        .write(&repo_id, "stash_branch")
        .op(op_id)
        .undoable(request)
        .run(|git| async move { stash::branch(&git, &name, &stash).await })
        .await
}

#[tauri::command]
pub async fn stash_drop(state: State<'_>, repo_id: RepoId, stash: StashRef) -> AppResult<()> {
    state
        .write(&repo_id, "stash_drop")
        .undoable(SnapshotRequest::refs("stashDrop", STASHES))
        .run(|git| async move { stash::drop_stash(&git, &stash).await })
        .await
}

/// Deletes all stashes, and returns what they were.
#[tauri::command]
pub async fn stash_clear(state: State<'_>, repo_id: RepoId) -> AppResult<Vec<StashEntry>> {
    state
        .write(&repo_id, "stash_clear")
        .undoable(SnapshotRequest::refs("stashClear", STASHES))
        .run(|git| async move { stash::clear(&git).await })
        .await
}

/// Changes the message of a stash, which moves it to the top of the list.
#[tauri::command]
pub async fn stash_rename(
    state: State<'_>,
    repo_id: RepoId,
    stash: StashRef,
    message: String,
) -> AppResult<StashRef> {
    state
        .write(&repo_id, "stash_rename")
        .undoable(SnapshotRequest::refs("stashRename", STASHES))
        .run(|git| async move { stash::rename(&git, &stash, &message).await })
        .await
}

/// Saves stashes under a ref that can be pushed.
#[tauri::command]
pub async fn stash_export(
    state: State<'_>,
    repo_id: RepoId,
    stashes: Vec<StashRef>,
    to: FullRefName,
) -> AppResult<()> {
    state
        .write(&repo_id, "stash_export")
        .undoable(SnapshotRequest::refs("stashExport", [to.as_str()]).detail(to.as_str()))
        .run(|git| async move { stash::export(&git, &stashes, &to).await })
        .await
}

/// Adds the stashes saved by `stash_export`.
#[tauri::command]
pub async fn stash_import(state: State<'_>, repo_id: RepoId, from: Revision) -> AppResult<()> {
    state
        .write(&repo_id, "stash_import")
        .run(|git| async move { stash::import(&git, &from).await })
        .await
}
