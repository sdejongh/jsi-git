//! Linked worktrees. Add one to the list of repositories with `repo_add` to open it.

use git_core::{
    files::DiskPath,
    undo::SnapshotRequest,
    worktree::{
        self, AddWorktreeOptions, RemoveWorktreeOptions, Worktree, WorktreeCheckout,
        WorktreeContent,
    },
};

use super::{State, require_confirmation};
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
};

#[tauri::command]
pub async fn worktree_list(state: State<'_>, repo_id: RepoId) -> AppResult<Vec<Worktree>> {
    state
        .read(&repo_id, "worktree_list")
        .run(|git| async move { worktree::list(&git).await })
        .await
}

/// What `worktree_remove` would delete: changes, new files, ignored ones, commits without a branch.
#[tauri::command]
pub async fn worktree_content(
    state: State<'_>,
    repo_id: RepoId,
    path: DiskPath,
) -> AppResult<WorktreeContent> {
    state
        .read(&repo_id, "worktree_content")
        .run(|git| async move { worktree::content(&git, &path).await })
        .await
}

/// Moving an existing branch (`reset`) can be undone.
#[tauri::command]
pub async fn worktree_add(
    state: State<'_>,
    repo_id: RepoId,
    path: DiskPath,
    checkout: WorktreeCheckout,
    options: Option<AddWorktreeOptions>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let options = options.unwrap_or_default();
    let mut job = state.write(&repo_id, "worktree_add").op(op_id);
    if let WorktreeCheckout::NewBranch {
        name, reset: true, ..
    } = &checkout
    {
        let request = SnapshotRequest::refs("worktreeAdd", [name.full_ref()]);
        job = job.undoable(request.detail(name.as_str()));
    }
    job.run(|git| async move { worktree::add(&git, &path, &checkout, &options).await })
        .await
}

/// Deletes the directory of a worktree, ignored files included. Needs `confirmed` when
/// `worktree_content` lists something. With `force` or `locked`, its
/// changes are lost for good: needs `confirmed`.
#[tauri::command]
pub async fn worktree_remove(
    state: State<'_>,
    repo_id: RepoId,
    path: DiskPath,
    options: Option<RemoveWorktreeOptions>,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let options = options.unwrap_or_default();
    const LOSS: &str = "removing a worktree with its changes";
    if options.force || options.locked {
        require_confirmation(confirmed, LOSS)?;
    } else if confirmed != Some(true) && path.as_path().exists() {
        // Git asks for `force` for the other files, but deletes these without a word.
        let target = path.clone();
        let content = state
            .read(&repo_id, "worktree_content")
            .run(|git| async move { worktree::content(&git, &target).await })
            .await?;
        if !content.ignored.is_empty() || content.only_here > 0 {
            require_confirmation(confirmed, LOSS)?;
        }
    }
    state
        .write(&repo_id, "worktree_remove")
        .op(op_id)
        .run(|git| async move { worktree::remove(&git, &path, &options).await })
        .await
}

#[tauri::command]
pub async fn worktree_move(
    state: State<'_>,
    repo_id: RepoId,
    path: DiskPath,
    new_path: DiskPath,
    force: bool,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "worktree_move")
        .op(op_id)
        .run(|git| async move { worktree::relocate(&git, &path, &new_path, force).await })
        .await
}

#[tauri::command]
pub async fn worktree_lock(
    state: State<'_>,
    repo_id: RepoId,
    path: DiskPath,
    reason: Option<String>,
) -> AppResult<()> {
    state
        .write(&repo_id, "worktree_lock")
        .run(|git| async move { worktree::lock(&git, &path, reason.as_deref()).await })
        .await
}

#[tauri::command]
pub async fn worktree_unlock(state: State<'_>, repo_id: RepoId, path: DiskPath) -> AppResult<()> {
    state
        .write(&repo_id, "worktree_unlock")
        .run(|git| async move { worktree::unlock(&git, &path).await })
        .await
}

/// Forgets the worktrees whose directory is gone. A detached HEAD can be the last thing leading to
/// some commits: without `dryRun`, needs `confirmed`.
#[tauri::command]
pub async fn worktree_prune(
    state: State<'_>,
    repo_id: RepoId,
    dry_run: bool,
    confirmed: Option<bool>,
) -> AppResult<Vec<String>> {
    if !dry_run {
        require_confirmation(confirmed, "pruning worktrees")?;
    }
    state
        .write(&repo_id, "worktree_prune")
        .run(|git| async move { worktree::prune(&git, dry_run).await })
        .await
}

#[tauri::command]
pub async fn worktree_repair(
    state: State<'_>,
    repo_id: RepoId,
    paths: Vec<DiskPath>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "worktree_repair")
        .op(op_id)
        .run(|git| async move { worktree::repair(&git, &paths).await })
        .await
}
