//! The app itself, and the other programs of the system.

use serde::Serialize;
use tauri::{AppHandle, Runtime, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use tokio::sync::oneshot;
use ts_rs::TS;

use super::State;
use crate::{
    error::{AppError, AppErrorKind, AppResult},
    ids::RepoId,
    tools::{self, InstalledTools},
};
use git_core::RepoPath;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AppInfo {
    pub version: String,
    /// `linux`, `windows` or `macos`.
    pub platform: String,
    pub git: GitInfo,
    /// What went wrong before the UI could listen to events, such as an unreadable settings file.
    pub problems: Vec<AppError>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(export)]
pub enum GitInfo {
    Found {
        path: String,
        version: String,
    },
    /// Not installed, too old, or the path in the settings is wrong. Nothing works without it.
    Unusable {
        error: AppError,
    },
}

fn info(state: &State<'_>) -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION").to_owned(),
        platform: std::env::consts::OS.to_owned(),
        git: match state.git_binary() {
            Ok(git) => GitInfo::Found {
                path: git.path().to_string_lossy().into_owned(),
                version: git.version().full.clone(),
            },
            Err(error) => GitInfo::Unusable {
                error: error.into(),
            },
        },
        problems: state.startup_problems.clone(),
    }
}

#[tauri::command]
pub async fn app_info(state: State<'_>) -> AppResult<AppInfo> {
    Ok(info(&state))
}

/// Looks for git again, for example after it was installed.
#[tauri::command]
pub async fn app_detect_git(state: State<'_>) -> AppResult<AppInfo> {
    state.detect_git().await;
    Ok(info(&state))
}

/// Returns `null` if the user cancels.
#[tauri::command]
pub async fn app_pick_directory<R: Runtime>(
    window: WebviewWindow<R>,
    title: String,
) -> AppResult<Option<String>> {
    let (sender, receiver) = oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title(title)
        .pick_folder(move |path| {
            let _ = sender.send(path);
        });
    let path = receiver.await.ok().flatten();
    Ok(path.map(|path| path.simplified().to_string()))
}

/// Chooses a file that exists. Returns `null` if the user cancels.
#[tauri::command]
pub async fn app_pick_file<R: Runtime>(
    window: WebviewWindow<R>,
    title: String,
) -> AppResult<Option<String>> {
    let (sender, receiver) = oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title(title)
        .pick_file(move |path| {
            let _ = sender.send(path);
        });
    let path = receiver.await.ok().flatten();
    Ok(path.map(|path| path.simplified().to_string()))
}

/// Chooses where to save a file. The system asks before one that exists is replaced. Returns `null`
/// if the user cancels.
#[tauri::command]
pub async fn app_pick_save_file<R: Runtime>(
    window: WebviewWindow<R>,
    title: String,
    default_name: String,
) -> AppResult<Option<String>> {
    let (sender, receiver) = oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title(title)
        .set_file_name(default_name)
        .save_file(move |path| {
            let _ = sender.send(path);
        });
    let path = receiver.await.ok().flatten();
    Ok(path.map(|path| path.simplified().to_string()))
}

/// Shows a repository in the file manager.
#[tauri::command]
pub async fn app_open_folder<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_>,
    repo_id: RepoId,
) -> AppResult<()> {
    let path = state.directory(&repo_id)?;
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(failed)
}

/// Selects a file of a repository in the file manager.
#[tauri::command]
pub async fn app_reveal_file<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_>,
    repo_id: RepoId,
    path: RepoPath,
) -> AppResult<()> {
    let path = path.under(&state.directory(&repo_id)?)?;
    app.opener().reveal_item_in_dir(path).map_err(failed)
}

/// Opens a terminal in a repository.
#[tauri::command]
pub async fn app_open_terminal(state: State<'_>, repo_id: RepoId) -> AppResult<()> {
    let terminal = state.settings.get().tools.terminal;
    tools::open_terminal(&state.trusted_directory(&repo_id)?, terminal.as_ref())
}

/// The programs found on this computer, to choose from in the settings.
#[tauri::command]
pub async fn app_installed_tools() -> AppResult<InstalledTools> {
    Ok(tools::installed())
}

/// Opens a repository, or one of its files, in the editor of the settings, or else in the first one
/// that `app_installed_tools` finds.
#[tauri::command]
pub async fn app_open_editor(
    state: State<'_>,
    repo_id: RepoId,
    path: Option<RepoPath>,
) -> AppResult<()> {
    let directory = state.trusted_directory(&repo_id)?;
    let path = match path {
        Some(path) => path.under(&directory)?,
        None => directory,
    };
    let editor = state.settings.get().tools.editor;
    tools::open_editor(&path, editor.as_ref())
}

/// Opens a web page in the browser.
#[tauri::command]
pub async fn app_open_url<R: Runtime>(app: AppHandle<R>, url: String) -> AppResult<()> {
    tools::check_url(&url)?;
    app.opener().open_url(url, None::<&str>).map_err(failed)
}

#[allow(clippy::needless_pass_by_value)] // For `map_err`.
fn failed(error: tauri_plugin_opener::Error) -> AppError {
    AppError::new(AppErrorKind::ToolFailed, error.to_string())
}
