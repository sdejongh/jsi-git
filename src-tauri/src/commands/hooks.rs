//! Hooks. Restore points do not cover them: what replaces or deletes one needs `confirmed`.

use git_core::hooks::{self, HookName, HookRun, Hooks, RunHookOptions};

use super::{State, require_confirmation, stream::Lines};
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
};

#[tauri::command]
pub async fn hooks_list(state: State<'_>, repo_id: RepoId) -> AppResult<Hooks> {
    state
        .read(&repo_id, "hooks_list")
        .run(|git| async move { hooks::list(&git).await })
        .await
}

/// The content of a hook, or of its sample.
#[tauri::command]
pub async fn hooks_read(state: State<'_>, repo_id: RepoId, name: HookName) -> AppResult<String> {
    state
        .read(&repo_id, "hooks_read")
        .run(|git| async move { hooks::read(&git, &name).await })
        .await
}

/// Installs a program that git runs later.
#[tauri::command]
pub async fn hooks_write(
    state: State<'_>,
    repo_id: RepoId,
    name: HookName,
    content: String,
    enable: bool,
    confirmed: Option<bool>,
) -> AppResult<()> {
    require_confirmation(confirmed, "replacing a hook")?;
    state
        .write(&repo_id, "hooks_write")
        .run(|git| async move { hooks::write(&git, &name, &content, enable).await })
        .await
}

#[tauri::command]
pub async fn hooks_enable(state: State<'_>, repo_id: RepoId, name: HookName) -> AppResult<()> {
    state
        .write(&repo_id, "hooks_enable")
        .run(|git| async move { hooks::enable(&git, &name).await })
        .await
}

#[tauri::command]
pub async fn hooks_disable(state: State<'_>, repo_id: RepoId, name: HookName) -> AppResult<()> {
    state
        .write(&repo_id, "hooks_disable")
        .run(|git| async move { hooks::disable(&git, &name).await })
        .await
}

#[tauri::command]
pub async fn hooks_create_from_sample(
    state: State<'_>,
    repo_id: RepoId,
    name: HookName,
) -> AppResult<()> {
    state
        .write(&repo_id, "hooks_create_from_sample")
        .run(|git| async move { hooks::create_from_sample(&git, &name).await })
        .await
}

#[tauri::command]
pub async fn hooks_delete(
    state: State<'_>,
    repo_id: RepoId,
    name: HookName,
    confirmed: Option<bool>,
) -> AppResult<()> {
    require_confirmation(confirmed, "deleting a hook")?;
    state
        .write(&repo_id, "hooks_delete")
        .run(|git| async move { hooks::delete(&git, &name).await })
        .await
}

/// **Runs the hook.** A failure is a result, with its exit code. The output also comes with
/// `console:output`; cancel to stop.
#[tauri::command]
pub async fn hooks_run(
    state: State<'_>,
    repo_id: RepoId,
    name: HookName,
    options: Option<RunHookOptions>,
    op_id: OpId,
) -> AppResult<HookRun> {
    let options = options.unwrap_or_default();
    let sink = state.sink.clone();
    let id = op_id.clone();
    state
        .write(&repo_id, "hooks_run")
        .op(Some(op_id))
        .run(|git| async move {
            let lines = Lines::default();
            let running = hooks::run_streaming(&git, &name, &options, |line| lines.push(line));
            lines.forward(&*sink, &id, running).await
        })
        .await
}
