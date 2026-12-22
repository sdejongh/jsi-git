//! Events sent to the UI. [`BackendEvents`] is their list.

use serde::Serialize;
use ts_rs::TS;

use crate::{
    command_log::LoggedCommand,
    commands::{console::ConsoleOutput, interop::DaemonReady},
    error::AppError,
    operations::{OpInfo, OpProgress},
    prompt::{EditorRequest, PromptClosed, PromptRequest},
    registry::Registry,
    settings::Settings,
    watcher::RepoChanged,
};

/// Something went wrong outside any command the UI called.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AppProblem {
    pub error: AppError,
}

macro_rules! events {
    ($($(#[$meta:meta])* $variant:ident($field:ident, $name:literal): $payload:ty,)*) => {
        /// Payload of each event, by name.
        #[derive(TS)]
        #[ts(export)]
        #[allow(dead_code)] // Only exists in TypeScript.
        pub struct BackendEvents {
            $($(#[$meta])* #[ts(rename = $name)] $field: $payload,)*
        }

        #[derive(Debug, Clone, Serialize)]
        #[serde(untagged)]
        pub enum AppEvent {
            $($variant($payload),)*
        }

        impl AppEvent {
            pub fn name(&self) -> &'static str {
                match self {
                    $(Self::$variant(_) => $name,)*
                }
            }
        }
    };
}

events! {
    /// Part of a repository changed on disk, whoever changed it.
    RepoChanged(repo_changed, "repo:changed"): RepoChanged,
    /// The list of repositories, their groups or the open tabs changed.
    RegistryChanged(registry_changed, "registry:changed"): Registry,
    SettingsChanged(settings_changed, "settings:changed"): Settings,
    /// An operation is waiting, started or ended.
    OpState(op_state, "op:state"): OpInfo,
    OpProgress(op_progress, "op:progress"): OpProgress,
    /// Sent when a git command starts, and again with the same id when it ends.
    GitCommand(git_command, "git:command"): LoggedCommand,
    /// Git or ssh needs a password, a confirmation... Answer with `prompt_reply`.
    PromptRequest(prompt_request, "prompt:request"): PromptRequest,
    /// Git opened its editor. Answer with `editor_reply`.
    EditorRequest(editor_request, "editor:request"): EditorRequest,
    /// The question does not need an answer any more, whether it was given or not.
    PromptClosed(prompt_closed, "prompt:closed"): PromptClosed,
    ConsoleOutput(console_output, "console:output"): ConsoleOutput,
    AppProblem(app_problem, "app:problem"): AppProblem,
    DaemonReady(daemon_ready, "daemon:ready"): DaemonReady,
}

/// Where events go: to the window, or to a list in tests.
pub trait EventSink: Send + Sync {
    fn emit(&self, event: AppEvent);
}

impl<F: Fn(AppEvent) + Send + Sync> EventSink for F {
    fn emit(&self, event: AppEvent) {
        self(event);
    }
}
