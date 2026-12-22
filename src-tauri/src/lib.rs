//! The backend of JSI Git: a thin layer between the UI and `git-core`.
//!
//! Everything but [`commands`] and this file works without Tauri: see [`state::AppState`].

pub mod command_log;
pub mod commands;
pub mod error;
pub mod events;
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
        commands::app::app_open_folder,
        commands::app::app_reveal_file,
        commands::app::app_open_terminal,
        commands::app::app_open_editor,
        commands::app::app_open_url,
        // Repositories
        commands::repo::repo_list,
        commands::repo::repo_add,
        commands::repo::repo_scan,
        commands::repo::repo_create,
        commands::repo::repo_clone,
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
    ]
}

fn set_up(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let config_dir = match std::env::var_os(CONFIG_DIR_VARIABLE) {
        Some(directory) => PathBuf::from(directory),
        None => app.path().app_config_dir()?,
    };
    let environment = Environment {
        config_dir,
        program: dunce::simplified(&std::env::current_exe()?).to_owned(),
        sink: Arc::new(WindowSink(app.handle().clone())),
        secrets: Arc::new(secrets::SystemStore::default()),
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
            let location = commands::repo::locate(&state, path).await?;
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
