//! What the UI can call. Thin functions: checks and git logic are in `git-core` and `state`.
//!
//! See "Adding a command" in docs/ARCHITECTURE.md. Arguments are in camelCase on the UI side.

pub mod app;
pub mod branch;
pub mod command_log;
pub mod console;
pub mod credential;
pub mod diff;
pub mod file;
pub mod group;
pub mod history;
pub mod op;
pub mod prompt;
pub mod remote;
pub mod repo;
pub mod reset;
pub mod settings;
pub mod stage;
pub mod stash;
pub mod status;
pub mod tab;
pub mod tag;
pub mod undo;

use std::sync::Arc;

use crate::state::AppState;

/// First parameter of the commands.
pub type State<'a> = tauri::State<'a, Arc<AppState>>;
