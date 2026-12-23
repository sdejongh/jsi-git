//! The backend of JSI Git: a thin layer between the UI and `git-core`.
//!
//! Everything but [`commands`] and this file works without Tauri: see [`state::AppState`].

pub mod command_log;
pub mod commands;
pub mod error;
pub mod events;
pub mod forge;
pub mod ids;
pub mod locks;
pub mod operations;
pub mod prompt;
pub mod registry;
pub mod secrets;
pub mod settings;
pub mod state;
pub mod store;
pub mod tools;
pub mod watcher;

use std::{
    path::{Path, PathBuf},
    process::ExitCode,
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
};

use tauri::{AppHandle, Emitter, Manager, RunEvent, Runtime, WebviewWindowBuilder, ipc::Invoke};

use error::AppError;
use events::{AppEvent, AppProblem, EventSink};
use state::{AppState, Environment};

/// Another directory for the settings and the list of repositories, for tests.
const CONFIG_DIR_VARIABLE: &str = "JSI_GIT_CONFIG_DIR";

/// With the value `memory`, tokens and passwords are kept until the app closes, instead of in the
/// keyring of the user. For tests.
const KEYRING_VARIABLE: &str = "JSI_GIT_KEYRING";

const MAIN_WINDOW: &str = "main";

/// Locks even if a thread panicked with the lock: the values behind it are always complete.
pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn main() -> ExitCode {
    if let Some(code) = prompt::helper::run_if_requested() {
        return code;
    }
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("JSI Git cannot start: {error}");
            ExitCode::FAILURE
        }
    }
}

/// Sends events to the window.
struct WindowSink(AppHandle);

impl EventSink for WindowSink {
    fn emit(&self, event: AppEvent) {
        // Fails once the window is closed.
        let _ = self.0.emit(event.name(), event);
    }
}

fn run() -> tauri::Result<()> {
    let app = tauri::Builder::default()
        // First: when the app is running already, nothing else must start.
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            open_argument(app, &args, Path::new(&cwd));
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_opener::Builder::new()
                // It would handle clicks on links in the page, without our check.
                .open_js_links_on_click(false)
                .build(),
        )
        .setup(|app| set_up(app))
        .invoke_handler(handler())
        .build(tauri::generate_context!())?;

    let is_stopping = AtomicBool::new(false);
    app.run(move |app, event| {
        if let RunEvent::ExitRequested { api, code, .. } = event
            && !is_stopping.swap(true, Ordering::Relaxed)
        {
            // Lets git stop properly first. Then this event comes again.
            api.prevent_exit();
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Some(state) = app.try_state::<Arc<AppState>>() {
                    state.shut_down().await;
                }
                app.exit(code.unwrap_or_default());
            });
        }
    });
    Ok(())
}

/// The commands that the page can call.
pub fn handler<R: Runtime>() -> impl Fn(Invoke<R>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        commands::app::app_info,
        commands::app::app_detect_git,
        commands::app::app_pick_directory,
        commands::app::app_pick_file,
        commands::app::app_pick_save_file,
        commands::app::app_open_folder,
        commands::app::app_reveal_file,
        commands::app::app_open_terminal,
        commands::app::app_open_editor,
        commands::app::app_installed_tools,
        commands::app::app_open_url,
        // Repositories
        commands::repo::repo_list,
        commands::repo::repo_add,
        commands::repo::repo_scan,
        commands::repo::repo_create,
        commands::repo::repo_clone,
        commands::repo::repo_programs,
        commands::repo::repo_trust,
        commands::repo::repo_distrust,
        commands::repo::repo_forget,
        commands::repo::repo_rename,
        commands::repo::repo_relocate,
        commands::repo::repo_move,
        commands::repo::repo_open,
        commands::repo::repo_close,
        commands::repo::repo_set_view,
        commands::repo::repo_summary,
        commands::repo::repo_info,
        commands::group::group_create,
        commands::group::group_rename,
        commands::group::group_set_collapsed,
        commands::group::group_move,
        commands::group::group_delete,
        commands::tab::tab_move,
        // Host services
        commands::settings::settings_get,
        commands::settings::settings_update,
        commands::op::op_list,
        commands::op::op_cancel,
        commands::command_log::command_log_list,
        commands::command_log::command_log_clear,
        commands::prompt::prompt_list,
        commands::prompt::prompt_reply,
        commands::prompt::editor_reply,
        commands::credential::credential_status,
        commands::credential::credential_list,
        commands::credential::credential_forget,
        commands::console::console_run,
        // Undo
        commands::undo::undo_state,
        commands::undo::undo_preview,
        commands::undo::undo_undo,
        commands::undo::undo_redo,
        commands::undo::undo_restore,
        // Status, differences and index
        commands::status::status_get,
        commands::status::operation_list,
        commands::diff::diff_files,
        commands::diff::diff_file,
        commands::stage::stage_paths,
        commands::stage::stage_all,
        commands::stage::stage_lines,
        commands::stage::unstage_paths,
        commands::stage::unstage_all,
        commands::stage::unstage_lines,
        commands::stage::discard_paths,
        commands::stage::discard_lines,
        // Refs and history
        commands::branch::branch_list,
        commands::branch::branch_list_merged,
        commands::branch::branch_compare,
        commands::branch::branch_create,
        commands::branch::branch_switch,
        commands::branch::branch_rename,
        commands::branch::branch_delete,
        commands::branch::branch_set_upstream,
        commands::branch::branch_description,
        commands::branch::branch_set_description,
        commands::tag::tag_list,
        commands::tag::tag_detail,
        commands::tag::tag_verify,
        commands::tag::tag_create,
        commands::tag::tag_delete,
        commands::tag::tag_push,
        commands::tag::tag_delete_remote,
        commands::history::history_page,
        commands::history::history_commit,
        // Remotes
        commands::remote::remote_list,
        commands::remote::remote_add,
        commands::remote::remote_rename,
        commands::remote::remote_remove,
        commands::remote::remote_set_urls,
        commands::remote::remote_set_refspecs,
        commands::remote::remote_set_head,
        commands::remote::remote_prune,
        commands::remote::remote_fetch,
        commands::remote::remote_pull,
        commands::remote::remote_push_destination,
        commands::remote::remote_push,
        commands::remote::remote_push_mirror,
        commands::remote::remote_refs,
        // Stashes, reset and files
        commands::stash::stash_list,
        commands::stash::stash_show,
        commands::stash::stash_push,
        commands::stash::stash_apply,
        commands::stash::stash_pop,
        commands::stash::stash_branch,
        commands::stash::stash_drop,
        commands::stash::stash_clear,
        commands::stash::stash_rename,
        commands::stash::stash_export,
        commands::stash::stash_import,
        commands::reset::reset_run,
        commands::reset::restore_paths,
        commands::file::file_rename,
        commands::file::file_remove,
        commands::file::file_intent_to_add,
        commands::file::file_flags,
        commands::file::file_set_flags,
        commands::file::ignore_add,
        commands::file::ignore_explain,
        // More of the history
        commands::history::history_file,
        commands::history::history_lines,
        commands::history::history_signatures,
        commands::history::history_shortlog,
        commands::history::history_describe,
        commands::history::history_name_rev,
        commands::history::history_cherry,
        commands::diff::diff_sides,
        commands::diff::diff_configured_tool,
        commands::diff::diff_external,
        // Creating history
        commands::commit::commit_create,
        commands::commit::commit_fixup,
        commands::commit::commit_prepared_message,
        commands::commit::commit_message_template,
        commands::commit::commit_recent_messages,
        commands::commit::commit_signing_config,
        commands::merge::merge_run,
        commands::merge::merge_continue,
        commands::merge::merge_abort,
        commands::merge::merge_quit,
        commands::merge::merge_preview,
        commands::merge::merge_default_message,
        commands::rebase::rebase_run,
        commands::rebase::rebase_plan,
        commands::rebase::rebase_start,
        commands::rebase::rebase_state,
        commands::rebase::rebase_edit_todo,
        commands::rebase::rebase_continue,
        commands::rebase::rebase_skip,
        commands::rebase::rebase_abort,
        commands::rebase::rebase_quit,
        commands::rebase::rebase_range_diff,
        commands::pick::pick_run,
        commands::pick::pick_revert,
        commands::pick::pick_continue,
        commands::pick::pick_skip,
        commands::pick::pick_abort,
        commands::pick::pick_quit,
        commands::am::am_apply,
        commands::am::am_continue,
        commands::am::am_skip,
        commands::am::am_abort,
        commands::am::am_quit,
        commands::conflict::conflict_list,
        commands::conflict::conflict_read,
        commands::conflict::conflict_read_version,
        commands::conflict::conflict_resolve_with_side,
        commands::conflict::conflict_resolve_regions,
        commands::conflict::conflict_resolve_with_text,
        commands::conflict::conflict_mark_resolved,
        commands::conflict::conflict_mark_unresolved,
        commands::conflict::conflict_restore,
        commands::conflict::conflict_merge_tools,
        commands::conflict::conflict_run_merge_tool,
        commands::conflict::conflict_rerere_status,
        commands::conflict::conflict_set_rerere_enabled,
        commands::conflict::conflict_forget_resolutions,
        commands::rewrite::rewrite_plan,
        commands::rewrite::rewrite_execute,
        commands::rewrite::rewrite_purge_impact,
        commands::rewrite::rewrite_purge,
        commands::patch::patch_format,
        commands::patch::patch_check,
        commands::patch::patch_apply,
        commands::patch::patch_request_pull,
        commands::patch::patch_email_preview,
        commands::patch::patch_email_send,
        commands::patch::patch_imap_send,
        commands::patch::patch_quiltimport,
        // Worktrees and submodules
        commands::worktree::worktree_list,
        commands::worktree::worktree_content,
        commands::worktree::worktree_add,
        commands::worktree::worktree_remove,
        commands::worktree::worktree_move,
        commands::worktree::worktree_lock,
        commands::worktree::worktree_unlock,
        commands::worktree::worktree_prune,
        commands::worktree::worktree_repair,
        commands::submodule::submodule_list,
        commands::submodule::submodule_content,
        commands::submodule::submodule_add,
        commands::submodule::submodule_init,
        commands::submodule::submodule_update,
        commands::submodule::submodule_sync,
        commands::submodule::submodule_deinit,
        commands::submodule::submodule_remove,
        commands::submodule::submodule_set_branch,
        commands::submodule::submodule_set_url,
        commands::submodule::submodule_fetch,
        commands::submodule::submodule_foreach,
        commands::subtree::subtree_installed,
        commands::subtree::subtree_list,
        commands::subtree::subtree_add,
        commands::subtree::subtree_pull,
        commands::subtree::subtree_merge,
        commands::subtree::subtree_push,
        commands::subtree::subtree_split,
        commands::lfs::lfs_info,
        commands::lfs::lfs_install,
        commands::lfs::lfs_uninstall,
        commands::lfs::lfs_patterns,
        commands::lfs::lfs_track,
        commands::lfs::lfs_untrack,
        commands::lfs::lfs_files,
        commands::lfs::lfs_status,
        commands::lfs::lfs_fetch,
        commands::lfs::lfs_pull,
        commands::lfs::lfs_push,
        commands::lfs::lfs_locks,
        commands::lfs::lfs_lock,
        commands::lfs::lfs_unlock,
        commands::lfs::lfs_prune,
        commands::lfs::lfs_migrate,
        // Investigating
        commands::bisect::bisect_state,
        commands::bisect::bisect_candidates,
        commands::bisect::bisect_start,
        commands::bisect::bisect_mark,
        commands::bisect::bisect_reset,
        commands::bisect::bisect_log,
        commands::bisect::bisect_replay,
        commands::bisect::bisect_run,
        commands::reflog::reflog_entries,
        commands::reflog::reflog_lost_commits,
        commands::reflog::reflog_recover,
        commands::reflog::reflog_expire,
        commands::reflog::reflog_delete_entry,
        commands::blame::blame_file,
        commands::search::search_grep,
        commands::files::files_tree,
        commands::files::files_read,
        commands::files::files_list,
        commands::files::files_save,
        commands::files::files_last_changes,
        commands::files::files_archive,
        commands::files::files_attributes,
        // Exchange and storage
        commands::bundle::bundle_create,
        commands::bundle::bundle_verify,
        commands::bundle::bundle_fetch,
        commands::notes::notes_namespaces,
        commands::notes::notes_list,
        commands::notes::notes_show,
        commands::notes::notes_set,
        commands::notes::notes_append,
        commands::notes::notes_remove,
        commands::notes::notes_copy,
        commands::notes::notes_prune,
        commands::notes::notes_merge,
        commands::notes::notes_merge_conflicts,
        commands::notes::notes_resolve_conflict,
        commands::notes::notes_commit_merge,
        commands::notes::notes_abort_merge,
        commands::replace::replace_list,
        commands::replace::replace_create,
        commands::replace::replace_graft,
        commands::replace::replace_edit,
        commands::replace::replace_delete,
        commands::replace::replace_convert_grafts,
        commands::sparse::sparse_state,
        commands::sparse::sparse_folders,
        commands::sparse::sparse_preview,
        commands::sparse::sparse_clone_extent,
        commands::sparse::sparse_set,
        commands::sparse::sparse_add,
        commands::sparse::sparse_reapply,
        commands::sparse::sparse_disable,
        commands::sparse::sparse_backfill,
        commands::sparse::sparse_deepen,
        // Configuration and upkeep
        commands::config::config_entries,
        commands::config::config_get_all,
        commands::config::config_runs_program,
        commands::config::config_set,
        commands::config::config_add,
        commands::config::config_replace_all,
        commands::config::config_replace_value,
        commands::config::config_unset_all,
        commands::config::config_unset_value,
        commands::config::config_rename_section,
        commands::config::config_remove_section,
        commands::config::config_add_include,
        commands::config::config_aliases,
        commands::config::config_identity,
        commands::config::config_set_identity,
        commands::config::config_read_mailmap,
        commands::config::config_write_mailmap,
        commands::config::config_check_mailmap,
        commands::config::config_read_attributes,
        commands::config::config_write_attributes,
        commands::hooks::hooks_list,
        commands::hooks::hooks_read,
        commands::hooks::hooks_write,
        commands::hooks::hooks_enable,
        commands::hooks::hooks_disable,
        commands::hooks::hooks_create_from_sample,
        commands::hooks::hooks_delete,
        commands::hooks::hooks_run,
        commands::maint::maint_gc,
        commands::maint::maint_repack,
        commands::maint::maint_prune,
        commands::maint::maint_pack_refs,
        commands::maint::maint_write_commit_graph,
        commands::maint::maint_verify_commit_graph,
        commands::maint::maint_multi_pack_index,
        commands::maint::maint_fsck,
        commands::maint::maint_count_objects,
        commands::maint::maint_large_objects,
        commands::maint::maint_run,
        commands::maint::maint_start_schedule,
        commands::maint::maint_stop_schedule,
        commands::maint::maint_register,
        commands::maint::maint_unregister,
        commands::maint::maint_registered,
        commands::maint::maint_status_acceleration,
        commands::maint::maint_set_fsmonitor,
        commands::maint::maint_set_untracked_cache,
        commands::maint::maint_scalar_list,
        commands::maint::maint_scalar_register,
        commands::maint::maint_scalar_unregister,
        commands::maint::maint_scalar_reconfigure,
        commands::maint::maint_diagnose,
        commands::maint::maint_bugreport,
        commands::plumbing::plumbing_object,
        commands::plumbing::plumbing_object_text,
        commands::plumbing::plumbing_evaluate,
        commands::plumbing::plumbing_refs,
        commands::plumbing::plumbing_index_entries,
        commands::plumbing::plumbing_update_ref,
        commands::plumbing::plumbing_delete_ref,
        commands::plumbing::plumbing_symbolic_ref,
        commands::plumbing::plumbing_set_symbolic_ref,
        commands::plumbing::plumbing_delete_symbolic_ref,
        commands::plumbing::plumbing_ref_format,
        commands::plumbing::plumbing_migrate_ref_format,
        commands::interop::interop_components,
        commands::interop::interop_fast_export,
        commands::interop::interop_fast_import,
        commands::interop::interop_svn,
        commands::interop::interop_p4,
        commands::interop::interop_svn_clone,
        commands::interop::interop_p4_clone,
        commands::interop::interop_cvsimport,
        commands::interop::interop_daemon,
        commands::interop::interop_instaweb_start,
        commands::interop::interop_instaweb_stop,
        commands::repo::repo_statistics,
        // Hosting platforms
        commands::forge::account::forge_accounts,
        commands::forge::account::forge_detect,
        commands::forge::account::forge_add_account,
        commands::forge::account::forge_replace_token,
        commands::forge::account::forge_check_account,
        commands::forge::account::forge_remove_account,
        commands::forge::account::forge_use_for_git,
        commands::forge::account::forge_link_host,
        commands::forge::account::forge_remotes,
        commands::forge::repository::forge_repositories,
        commands::forge::repository::forge_owners,
        commands::forge::repository::forge_repository,
        commands::forge::repository::forge_create_repository,
        commands::forge::repository::forge_fork,
        commands::forge::pull::forge_pulls,
        commands::forge::pull::forge_pull,
        commands::forge::pull::forge_pull_commits,
        commands::forge::pull::forge_pull_threads,
        commands::forge::pull::forge_pull_reviews,
        commands::forge::pull::forge_fetch_pull,
        commands::forge::pull::forge_create_pull,
        commands::forge::pull::forge_comment_pull,
        commands::forge::pull::forge_comment_diff,
        commands::forge::pull::forge_reply,
        commands::forge::pull::forge_resolve,
        commands::forge::pull::forge_review,
        commands::forge::pull::forge_merge_pull,
        commands::forge::pull::forge_set_pull_state,
        commands::forge::issue::forge_issues,
        commands::forge::issue::forge_issue,
        commands::forge::issue::forge_issue_comments,
        commands::forge::issue::forge_create_issue,
        commands::forge::issue::forge_comment_issue,
        commands::forge::issue::forge_set_issue_state,
        commands::forge::issue::forge_labels,
        commands::forge::issue::forge_set_labels,
        commands::forge::issue::forge_assignable_users,
        commands::forge::issue::forge_set_assignees,
        commands::forge::ci::forge_commit_status,
        commands::forge::ci::forge_ci_runs,
        commands::forge::ci::forge_ci_jobs,
        commands::forge::ci::forge_rerun,
        commands::forge::release::forge_releases,
        commands::forge::release::forge_create_release,
    ]
}

fn set_up(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let config_dir = match std::env::var_os(CONFIG_DIR_VARIABLE) {
        Some(directory) => PathBuf::from(directory),
        None => app.path().app_config_dir()?,
    };
    let secrets: Arc<dyn secrets::SecretStore> = match std::env::var(KEYRING_VARIABLE) {
        Ok(kind) if kind == "memory" => Arc::new(secrets::MemoryStore::default()),
        _ => Arc::new(secrets::SystemStore::default()),
    };
    let environment = Environment {
        config_dir,
        program: dunce::simplified(&std::env::current_exe()?).to_owned(),
        sink: Arc::new(WindowSink(app.handle().clone())),
        secrets,
        limits: prompt::Limits::default(),
        watch: watcher::WatchOptions::default(),
        git_env: Vec::new(),
    };
    let state = tauri::async_runtime::block_on(AppState::start(environment))?;
    app.set_theme(window_theme(state.settings.get().interface.theme));
    app.manage(state);
    stop_on_signals(app.handle());

    // Not created by Tauri before this function, because the page calls commands at once.
    let config = app.config().app.windows.first().cloned();
    let config = config.ok_or("there is no window in tauri.conf.json")?;
    WebviewWindowBuilder::from_config(app.handle(), &config)?.build()?;

    let args: Vec<String> = std::env::args_os()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    open_argument(app.handle(), &args, &std::env::current_dir()?);
    Ok(())
}

/// Opens the repository given on the command line, if any.
fn open_argument(app: &AppHandle, args: &[String], cwd: &Path) {
    let argument = args.iter().skip(1).find(|arg| !arg.starts_with('-'));
    let (Some(path), Some(state)) = (argument, app.try_state::<Arc<AppState>>()) else {
        return;
    };
    let path = cwd.join(path);
    let state = state.inner().clone();
    tauri::async_runtime::spawn(async move {
        let opened = async {
            let location = state.locate(&path).await?;
            let repo_id = state.registry.add(location, None)?;
            state.open(&repo_id).await
        };
        if let Err(error) = opened.await {
            state.sink.emit(AppEvent::AppProblem(AppProblem { error }));
        }
    });
}

/// `None` follows the system.
pub(crate) fn window_theme(theme: settings::Theme) -> Option<tauri::Theme> {
    match theme {
        settings::Theme::System => None,
        settings::Theme::Light => Some(tauri::Theme::Light),
        settings::Theme::Dark => Some(tauri::Theme::Dark),
    }
}

/// Closes properly when the session ends, or with Ctrl+C in a terminal.
fn stop_on_signals(app: &AppHandle) {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        for kind in [
            SignalKind::terminate(),
            SignalKind::interrupt(),
            SignalKind::hangup(),
        ] {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Ok(mut signal) = signal(kind)
                    && signal.recv().await.is_some()
                {
                    app.exit(0);
                }
            });
        }
    }
    #[cfg(not(unix))]
    let _ = app;
}

/// Reports a problem that has no command to fail.
impl From<AppError> for AppProblem {
    fn from(error: AppError) -> Self {
        Self { error }
    }
}
