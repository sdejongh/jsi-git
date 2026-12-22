//! The error every command returns.

use git_core::{GitError, GitErrorKind};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub type AppResult<T> = Result<T, AppError>;

/// What went wrong outside git, in terms the UI can explain.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum AppErrorKind {
    /// The repository, the group... was removed from the list.
    NotRegistered,
    /// Two operations cannot have the same id.
    DuplicateOperation,
    /// Nobody waits for this answer any more: the question expired, or the operation ended.
    PromptClosed,
    /// The settings or the list of repositories cannot be read or saved.
    Storage,
    InvalidSettings,
    /// No Secret Service is running, or it refuses access.
    KeyringUnavailable,
    /// No program was found for this action. One can be chosen in the settings.
    ToolNotFound,
    ToolFailed,
    NothingToUndo,
    /// This command can lose something that no restore point would keep. Ask the user, then call
    /// again with `confirmed`.
    ConfirmationRequired,
    ShuttingDown,
}

/// Values do not overlap: each one tells which side it comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(untagged)]
#[ts(export)]
pub enum ErrorKind {
    Git(GitErrorKind),
    App(AppErrorKind),
}

/// Same fields as [`GitError`], so that the UI handles both alike.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AppError {
    pub kind: ErrorKind,
    /// In English. The UI shows its own text for `kind`, with this as detail.
    pub message: String,
    pub command: Option<String>,
    pub exit_code: Option<i32>,
    pub stderr: String,
}

impl AppError {
    pub fn new(kind: AppErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind: ErrorKind::App(kind),
            message: message.into(),
            command: None,
            exit_code: None,
            stderr: String::new(),
        }
    }

    pub fn is(&self, kind: AppErrorKind) -> bool {
        self.kind == ErrorKind::App(kind)
    }

    pub fn is_git(&self, kind: GitErrorKind) -> bool {
        self.kind == ErrorKind::Git(kind)
    }

    pub fn is_cancelled(&self) -> bool {
        self.is_git(GitErrorKind::Cancelled)
    }

    pub fn cancelled() -> Self {
        GitError::new(GitErrorKind::Cancelled, "the operation was cancelled").into()
    }
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for AppError {}

impl From<GitError> for AppError {
    fn from(error: GitError) -> Self {
        Self {
            kind: ErrorKind::Git(error.kind),
            message: error.message,
            command: error.command,
            exit_code: error.exit_code,
            stderr: error.stderr,
        }
    }
}

impl From<std::io::Error> for AppError {
    fn from(error: std::io::Error) -> Self {
        GitError::from(error).into()
    }
}
