//! Preferences. Changes are announced with `settings:changed`.

use serde_json::Value;
use tauri::{AppHandle, Runtime};

use super::State;
use crate::{error::AppResult, events::AppEvent, settings::Settings};

#[tauri::command]
pub async fn settings_get(state: State<'_>) -> AppResult<Settings> {
    Ok(state.settings.get())
}

/// Changes the settings present in `patch`, which has the shape of `Settings` with everything
/// optional. Returns all of them.
#[tauri::command]
pub async fn settings_update<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_>,
    patch: Value,
) -> AppResult<Settings> {
    let before = state.settings.get();
    let settings = state.settings.update(patch)?;
    if settings.interface.theme != before.interface.theme {
        app.set_theme(crate::window_theme(settings.interface.theme));
    }
    if settings.tools.git_path != before.tools.git_path {
        state.detect_git().await;
    }
    state.sink.emit(AppEvent::SettingsChanged(settings.clone()));
    Ok(settings)
}
