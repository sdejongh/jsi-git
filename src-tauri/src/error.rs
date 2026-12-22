//! The error every command returns.

use forge::ForgeError;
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

    // Hosting platforms
    /// The account was removed, or its token is not in the keyring any more.
    ForgeNoToken,
    /// This token belongs to another user than the account.
    ForgeOtherUser,
    /// The token is wrong, expired or revoked.
    ForgeUnauthorized,
    /// The token is valid but may not do this.
    ForgeForbidden,
    ForgeNotFound,
    ForgeRateLimited,
    /// The platform refuses the values.
    ForgeInvalid,
    /// Not possible in the current state, such as a merge with conflicts.
    ForgeConflict,
    ForgeNetwork,
    ForgeCertificate,
    /// Not the answer of a known platform.
    ForgeUnexpected,
    ForgeUnsupported,
    /// The address of the server cannot be used.
    ForgeAddress,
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
    /// More about a refusal of a hosting platform.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub forge: Option<Box<ForgeError>>,
}

impl AppError {
    pub fn new(kind: AppErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind: ErrorKind::App(kind),
            message: message.into(),
            command: None,
            exit_code: None,
            stderr: String::new(),
            forge: None,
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
            forge: None,
        }
    }
}

impl From<ForgeError> for AppError {
    fn from(error: ForgeError) -> Self {
        use AppErrorKind as Kind;
        let kind = match &error {
            ForgeError::Unauthorized { .. } => Kind::ForgeUnauthorized,
            ForgeError::Forbidden { .. } => Kind::ForgeForbidden,
            ForgeError::NotFound { .. } => Kind::ForgeNotFound,
            ForgeError::RateLimited { .. } => Kind::ForgeRateLimited,
            ForgeError::Validation { .. } => Kind::ForgeInvalid,
            ForgeError::Conflict { .. } => Kind::ForgeConflict,
            ForgeError::Network { .. } => Kind::ForgeNetwork,
            ForgeError::Tls { .. } => Kind::ForgeCertificate,
            ForgeError::UnexpectedResponse { .. } => Kind::ForgeUnexpected,
            ForgeError::Unsupported { .. } => Kind::ForgeUnsupported,
            ForgeError::InvalidConfig { .. } => Kind::ForgeAddress,
        };
        Self {
            forge: Some(Box::new(error.clone())),
            ..Self::new(kind, error.to_string())
        }
    }
}

impl From<std::io::Error> for AppError {
    fn from(error: std::io::Error) -> Self {
        GitError::from(error).into()
    }
}
