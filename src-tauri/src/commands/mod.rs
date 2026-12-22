//! What the UI can call. Thin functions: checks and git logic are in `git-core` and `state`.
//!
//! See "Adding a command" in docs/ARCHITECTURE.md. Arguments are in camelCase on the UI side.

pub mod am;
pub mod app;
pub mod bisect;
pub mod blame;
pub mod branch;
pub mod bundle;
pub mod command_log;
pub mod commit;
pub mod config;
pub mod conflict;
pub mod console;
pub mod credential;
pub mod diff;
pub mod file;
pub mod files;
pub mod forge;
pub mod group;
pub mod history;
pub mod hooks;
pub mod interop;
pub mod lfs;
pub mod maint;
pub mod merge;
pub mod notes;
pub mod op;
pub mod patch;
pub mod pick;
pub mod plumbing;
pub mod prompt;
pub mod rebase;
pub mod reflog;
pub mod remote;
pub mod replace;
pub mod repo;
pub mod reset;
pub mod rewrite;
pub mod search;
pub mod settings;
pub mod sparse;
pub mod stage;
pub mod stash;
pub mod status;
mod stream;
pub mod submodule;
pub mod subtree;
pub mod tab;
pub mod tag;
pub mod undo;
pub mod worktree;

use std::sync::Arc;

use crate::{
    error::{AppError, AppErrorKind, AppResult},
    state::AppState,
};

/// First parameter of the commands.
pub type State<'a> = tauri::State<'a, Arc<AppState>>;

/// Refuses what no restore point covers, until the user said yes.
fn require_confirmation(confirmed: Option<bool>, loss: &str) -> AppResult<()> {
    if confirmed == Some(true) {
        return Ok(());
    }
    Err(AppError::new(
        AppErrorKind::ConfirmationRequired,
        format!("{loss} cannot be undone"),
    ))
}
