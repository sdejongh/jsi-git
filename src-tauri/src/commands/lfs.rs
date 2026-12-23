//! Git LFS. Everything but `lfs_info` fails with `unsupported` when it is not installed.

use git_core::{
    RepoPath,
    lfs::{
        self, LfsChange, LfsFile, LfsInfo, LfsLock, LfsMigrateOptions, LfsMigration, LfsPattern,
        LfsTransferOptions,
    },
    undo::SnapshotRequest,
    validate::RemoteName,
};

use super::{State, require_confirmation};
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
    prompt::binding::Reach,
};

#[tauri::command]
pub async fn lfs_info(state: State<'_>, repo_id: RepoId) -> AppResult<LfsInfo> {
    state
        .read(&repo_id, "lfs_info")
        .run(|git| async move { lfs::info(&git).await })
        .await
}

#[tauri::command]
pub async fn lfs_install(state: State<'_>, repo_id: RepoId, local: bool) -> AppResult<()> {
    state
        .write(&repo_id, "lfs_install")
        .run(|git| async move { lfs::install(&git, local).await })
        .await
}

#[tauri::command]
pub async fn lfs_uninstall(state: State<'_>, repo_id: RepoId, local: bool) -> AppResult<()> {
    state
        .write(&repo_id, "lfs_uninstall")
        .run(|git| async move { lfs::uninstall(&git, local).await })
        .await
}

#[tauri::command]
pub async fn lfs_patterns(state: State<'_>, repo_id: RepoId) -> AppResult<Vec<LfsPattern>> {
    state
        .read(&repo_id, "lfs_patterns")
        .run(|git| async move { lfs::patterns(&git).await })
        .await
}

#[tauri::command]
pub async fn lfs_track(
    state: State<'_>,
    repo_id: RepoId,
    patterns: Vec<String>,
    lockable: bool,
) -> AppResult<()> {
    state
        .write(&repo_id, "lfs_track")
        .run(|git| async move { lfs::track(&git, &patterns, lockable).await })
        .await
}

#[tauri::command]
pub async fn lfs_untrack(
    state: State<'_>,
    repo_id: RepoId,
    patterns: Vec<String>,
) -> AppResult<()> {
    state
        .write(&repo_id, "lfs_untrack")
        .run(|git| async move { lfs::untrack(&git, &patterns).await })
        .await
}

#[tauri::command]
pub async fn lfs_files(
    state: State<'_>,
    repo_id: RepoId,
    op_id: Option<OpId>,
) -> AppResult<Vec<LfsFile>> {
    state
        .read(&repo_id, "lfs_files")
        .op(op_id)
        .run(|git| async move { lfs::files(&git).await })
        .await
}

#[tauri::command]
pub async fn lfs_status(state: State<'_>, repo_id: RepoId) -> AppResult<Vec<LfsChange>> {
    state
        .read(&repo_id, "lfs_status")
        .run(|git| async move { lfs::status(&git).await })
        .await
}

#[tauri::command]
pub async fn lfs_fetch(
    state: State<'_>,
    repo_id: RepoId,
    options: Option<LfsTransferOptions>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "lfs_fetch")
        .reaching(Reach::remote(options.remote.as_ref()))
        .op(op_id)
        .run(|git| async move { lfs::fetch(&git, &options).await })
        .await
}

#[tauri::command]
pub async fn lfs_pull(
    state: State<'_>,
    repo_id: RepoId,
    remote: Option<RemoteName>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "lfs_pull")
        .reaching(Reach::remote(remote.as_ref()))
        .op(op_id)
        .run(|git| async move { lfs::pull(&git, remote.as_ref()).await })
        .await
}

#[tauri::command]
pub async fn lfs_push(
    state: State<'_>,
    repo_id: RepoId,
    options: Option<LfsTransferOptions>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "lfs_push")
        .reaching(Reach::remote(options.remote.as_ref()))
        .op(op_id)
        .run(|git| async move { lfs::push(&git, &options).await })
        .await
}

#[tauri::command]
pub async fn lfs_locks(
    state: State<'_>,
    repo_id: RepoId,
    remote: Option<RemoteName>,
    op_id: Option<OpId>,
) -> AppResult<Vec<LfsLock>> {
    state
        .read(&repo_id, "lfs_locks")
        .reaching(Reach::remote(remote.as_ref()))
        .op(op_id)
        .run(|git| async move { lfs::locks(&git, remote.as_ref()).await })
        .await
}

#[tauri::command]
pub async fn lfs_lock(
    state: State<'_>,
    repo_id: RepoId,
    path: RepoPath,
    remote: Option<RemoteName>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "lfs_lock")
        .reaching(Reach::remote(remote.as_ref()))
        .op(op_id)
        .run(|git| async move { lfs::lock(&git, &path, remote.as_ref()).await })
        .await
}

/// With `force`, releases the lock of someone else on the server: needs `confirmed`.
#[tauri::command]
pub async fn lfs_unlock(
    state: State<'_>,
    repo_id: RepoId,
    path: RepoPath,
    remote: Option<RemoteName>,
    force: bool,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    if force {
        require_confirmation(confirmed, "releasing the lock of someone else")?;
    }
    state
        .write(&repo_id, "lfs_unlock")
        .reaching(Reach::remote(remote.as_ref()))
        .op(op_id)
        .run(|git| async move { lfs::unlock(&git, &path, remote.as_ref(), force).await })
        .await
}

/// Deletes old files of the local store. Without `dryRun`, needs `confirmed`.
#[tauri::command]
pub async fn lfs_prune(
    state: State<'_>,
    repo_id: RepoId,
    dry_run: bool,
    verify_remote: bool,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<String> {
    if !dry_run {
        require_confirmation(confirmed, "pruning LFS files")?;
    }
    state
        .write(&repo_id, "lfs_prune")
        .reaching(Reach::Repository)
        .op(op_id)
        .run(|git| async move { lfs::prune(&git, dry_run, verify_remote).await })
        .await
}

/// `import` and `export` rewrite commits, which can be undone.
#[tauri::command]
pub async fn lfs_migrate(
    state: State<'_>,
    repo_id: RepoId,
    migration: LfsMigration,
    options: Option<LfsMigrateOptions>,
    op_id: Option<OpId>,
) -> AppResult<String> {
    let options = options.unwrap_or_default();
    let mut job = state.write(&repo_id, "lfs_migrate").op(op_id);
    if migration != LfsMigration::Info {
        const REFS: [&str; 4] = ["refs/heads/", "refs/tags/", "refs/remotes/", "refs/stash"];
        job = job.undoable(SnapshotRequest::worktree("lfsMigrate").with_refs(REFS));
    }
    job.run(|git| async move { lfs::migrate(&git, migration, &options).await })
        .await
}
