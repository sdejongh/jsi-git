//! Maintenance. What deletes objects cannot be undone and needs `confirmed`.

use git_core::{
    files::DiskPath,
    maint::{
        self, FsckOptions, FsckReport, GcOptions, LargeObject, MaintenanceScheduler,
        MaintenanceTask, MultiPackIndexAction, ObjectCounts, RepackOptions, StatusAcceleration,
    },
};

use super::{State, require_confirmation};
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
};

/// Needs `confirmed`, unless everything is kept: `prune` is `never`, with `keepReflogs`.
#[tauri::command]
pub async fn maint_gc(
    state: State<'_>,
    repo_id: RepoId,
    options: Option<GcOptions>,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let options = options.unwrap_or_default();
    if !options.keeps_everything() {
        require_confirmation(confirmed, "deleting unreachable objects")?;
    }
    state
        .write(&repo_id, "maint_gc")
        .op(op_id)
        .run(|git| async move { maint::gc(&git, &options).await })
        .await
}

/// Needs `confirmed` with `all` and `deleteRedundant`, unless `keepUnreachable`.
#[tauri::command]
pub async fn maint_repack(
    state: State<'_>,
    repo_id: RepoId,
    options: Option<RepackOptions>,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let options = options.unwrap_or_default();
    if options.all && options.delete_redundant && !options.keep_unreachable {
        require_confirmation(confirmed, "deleting unreachable objects")?;
    }
    state
        .write(&repo_id, "maint_repack")
        .op(op_id)
        .run(|git| async move { maint::repack(&git, &options).await })
        .await
}

/// Returns the objects. Without `dryRun`, needs `confirmed`.
#[tauri::command]
pub async fn maint_prune(
    state: State<'_>,
    repo_id: RepoId,
    expire: Option<String>,
    dry_run: bool,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<Vec<String>> {
    if !dry_run {
        require_confirmation(confirmed, "pruning objects")?;
    }
    state
        .write(&repo_id, "maint_prune")
        .op(op_id)
        .run(|git| async move { maint::prune(&git, expire.as_deref(), dry_run).await })
        .await
}

#[tauri::command]
pub async fn maint_pack_refs(state: State<'_>, repo_id: RepoId) -> AppResult<()> {
    state
        .write(&repo_id, "maint_pack_refs")
        .run(|git| async move { maint::pack_refs(&git).await })
        .await
}

#[tauri::command]
pub async fn maint_write_commit_graph(
    state: State<'_>,
    repo_id: RepoId,
    changed_paths: bool,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "maint_write_commit_graph")
        .op(op_id)
        .run(|git| async move { maint::write_commit_graph(&git, changed_paths).await })
        .await
}

#[tauri::command]
pub async fn maint_verify_commit_graph(
    state: State<'_>,
    repo_id: RepoId,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .read(&repo_id, "maint_verify_commit_graph")
        .op(op_id)
        .run(|git| async move { maint::verify_commit_graph(&git).await })
        .await
}

#[tauri::command]
pub async fn maint_multi_pack_index(
    state: State<'_>,
    repo_id: RepoId,
    action: MultiPackIndexAction,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "maint_multi_pack_index")
        .op(op_id)
        .run(|git| async move { maint::multi_pack_index(&git, action).await })
        .await
}

/// Checks the integrity of the repository.
#[tauri::command]
pub async fn maint_fsck(
    state: State<'_>,
    repo_id: RepoId,
    options: Option<FsckOptions>,
    op_id: Option<OpId>,
) -> AppResult<FsckReport> {
    let options = options.unwrap_or_default();
    state
        // `lostFound` writes into the git directory.
        .write(&repo_id, "maint_fsck")
        .op(op_id)
        .run(|git| async move { maint::fsck(&git, &options).await })
        .await
}

#[tauri::command]
pub async fn maint_count_objects(state: State<'_>, repo_id: RepoId) -> AppResult<ObjectCounts> {
    state
        .read(&repo_id, "maint_count_objects")
        .run(|git| async move { maint::count_objects(&git).await })
        .await
}

#[tauri::command]
pub async fn maint_large_objects(
    state: State<'_>,
    repo_id: RepoId,
    count: usize,
    op_id: Option<OpId>,
) -> AppResult<Vec<LargeObject>> {
    let count = count.min(1000);
    state
        .read(&repo_id, "maint_large_objects")
        .op(op_id)
        .run(|git| async move { maint::largest_objects(&git, count).await })
        .await
}

/// Runs maintenance tasks, or the configured ones. When `gc` can be among them, needs `confirmed`.
#[tauri::command]
pub async fn maint_run(
    state: State<'_>,
    repo_id: RepoId,
    tasks: Vec<MaintenanceTask>,
    auto: bool,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    if tasks.is_empty() || tasks.contains(&MaintenanceTask::Gc) {
        require_confirmation(confirmed, "deleting unreachable objects")?;
    }
    state
        .write(&repo_id, "maint_run")
        .op(op_id)
        .run(|git| async move { maint::run_maintenance(&git, &tasks, auto).await })
        .await
}

/// Installs a scheduled task of the user. **Changes the system**: ask first.
#[tauri::command]
pub async fn maint_start_schedule(
    state: State<'_>,
    repo_id: RepoId,
    scheduler: MaintenanceScheduler,
) -> AppResult<()> {
    state
        .write(&repo_id, "maint_start_schedule")
        .run(|git| async move { maint::start_schedule(&git, scheduler).await })
        .await
}

/// Removes the schedule, for all repositories.
#[tauri::command]
pub async fn maint_stop_schedule(state: State<'_>, repo_id: RepoId) -> AppResult<()> {
    state
        .write(&repo_id, "maint_stop_schedule")
        .run(|git| async move { maint::stop_schedule(&git).await })
        .await
}

#[tauri::command]
pub async fn maint_register(state: State<'_>, repo_id: RepoId) -> AppResult<()> {
    state
        .write(&repo_id, "maint_register")
        .run(|git| async move { maint::register(&git).await })
        .await
}

#[tauri::command]
pub async fn maint_unregister(state: State<'_>, repo_id: RepoId) -> AppResult<()> {
    state
        .write(&repo_id, "maint_unregister")
        .run(|git| async move { maint::unregister(&git).await })
        .await
}

#[tauri::command]
pub async fn maint_registered(state: State<'_>, repo_id: RepoId) -> AppResult<Vec<String>> {
    state
        .read(&repo_id, "maint_registered")
        .run(|git| async move { maint::registered(&git).await })
        .await
}

#[tauri::command]
pub async fn maint_status_acceleration(
    state: State<'_>,
    repo_id: RepoId,
) -> AppResult<StatusAcceleration> {
    state
        .read(&repo_id, "maint_status_acceleration")
        .run(|git| async move { maint::status_acceleration(&git).await })
        .await
}

#[tauri::command]
pub async fn maint_set_fsmonitor(
    state: State<'_>,
    repo_id: RepoId,
    enabled: bool,
) -> AppResult<()> {
    state
        .write(&repo_id, "maint_set_fsmonitor")
        .run(|git| async move { maint::set_fsmonitor(&git, enabled).await })
        .await
}

#[tauri::command]
pub async fn maint_set_untracked_cache(
    state: State<'_>,
    repo_id: RepoId,
    enabled: bool,
) -> AppResult<()> {
    state
        .write(&repo_id, "maint_set_untracked_cache")
        .run(|git| async move { maint::set_untracked_cache(&git, enabled).await })
        .await
}

#[tauri::command]
pub async fn maint_scalar_list(state: State<'_>, repo_id: RepoId) -> AppResult<Vec<String>> {
    state
        .read(&repo_id, "maint_scalar_list")
        .run(|git| async move { maint::scalar_list(&git).await })
        .await
}

/// Changes the global configuration, and with `maintenance` the scheduled tasks: ask first.
#[tauri::command]
pub async fn maint_scalar_register(
    state: State<'_>,
    repo_id: RepoId,
    maintenance: bool,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "maint_scalar_register")
        .op(op_id)
        .run(|git| async move { maint::scalar_register(&git, maintenance).await })
        .await
}

#[tauri::command]
pub async fn maint_scalar_unregister(state: State<'_>, repo_id: RepoId) -> AppResult<()> {
    state
        .write(&repo_id, "maint_scalar_unregister")
        .run(|git| async move { maint::scalar_unregister(&git).await })
        .await
}

#[tauri::command]
pub async fn maint_scalar_reconfigure(state: State<'_>, repo_id: RepoId) -> AppResult<()> {
    state
        .write(&repo_id, "maint_scalar_reconfigure")
        .run(|git| async move { maint::scalar_reconfigure(&git).await })
        .await
}

/// Writes a zip about the repository and returns its path. With `includeRepository`, it holds the
/// history and the configuration, so possibly secrets.
#[tauri::command]
pub async fn maint_diagnose(
    state: State<'_>,
    repo_id: RepoId,
    directory: DiskPath,
    include_repository: bool,
    op_id: Option<OpId>,
) -> AppResult<String> {
    state
        .write(&repo_id, "maint_diagnose")
        .op(op_id)
        .run(|git| async move {
            maint::diagnose(&git, directory.as_path(), include_repository).await
        })
        .await
}

#[tauri::command]
pub async fn maint_bugreport(
    state: State<'_>,
    repo_id: RepoId,
    directory: DiskPath,
) -> AppResult<String> {
    state
        .write(&repo_id, "maint_bugreport")
        .run(|git| async move { maint::bugreport(&git, directory.as_path()).await })
        .await
}
