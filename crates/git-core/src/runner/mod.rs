//! The only place that starts git.
//!
//! [`Git`] is a cheap handle bound to a directory. It carries everything that surrounds a command
//! (cancellation, progress, logging, environment), so domain functions only take `&Git` and their
//! own options. [`Git::read`] and [`Git::write`] start a [`Cmd`], which is an argument vector and
//! never a shell string.

mod binary;
mod command;
mod environment;
mod index_copy;
mod process;
mod progress;
mod redact;

use std::{
    ffi::{OsStr, OsString},
    path::{Path, PathBuf},
    sync::Arc,
};

use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;
use ts_rs::TS;

pub use binary::{Feature, GitBinary, GitVersion, MINIMUM_VERSION};
pub use command::{Cmd, Output, StreamEvent};
pub use environment::strip_appimage;
pub use progress::Progress;
pub use redact::redact;

/// Whether a command only reads. Reads never take locks, so they can run alongside anything. Git
/// does not guarantee it by itself for all of them: see `index_copy`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum CommandMode {
    Read,
    Write,
}

/// A command, for the activity panel. Credentials are already removed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CommandRecord {
    /// Unique in this process; the same when the command starts and finishes.
    pub id: u64,
    pub cwd: String,
    /// The command as the user could type it, quoted for a POSIX shell.
    pub command: String,
    pub mode: CommandMode,
    /// Milliseconds since the Unix epoch.
    pub started_at: u64,
    pub result: Option<CommandResult>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CommandResult {
    pub duration_ms: u64,
    /// `None` if the process was killed or could not start.
    pub exit_code: Option<i32>,
    pub cancelled: bool,
    pub stderr: String,
}

/// Told about every command: once when it starts (`result` is `None`) and once when it ends.
///
/// Called from the task running git, so it must return quickly.
pub type Observer = Arc<dyn Fn(&CommandRecord) + Send + Sync>;

/// Asked before each command whether git may run in a directory. An error prevents it.
pub type Gate = Arc<dyn Fn(&Path) -> crate::Result<()> + Send + Sync>;

/// Receives the progress of the commands that report some.
pub type ProgressSink = Arc<dyn Fn(Progress) + Send + Sync>;

/// A git binary bound to a directory, and the context its commands run in.
///
/// For a repository with a worktree, the directory must be the root of the worktree
/// ([`crate::repo::open`] ensures it): paths printed by git are relative to it, and so are the
/// [`RepoPath`](crate::RepoPath)s given back.
#[derive(Clone)]
pub struct Git {
    binary: Arc<GitBinary>,
    cwd: PathBuf,
    env: Vec<(OsString, OsString)>,
    config: Vec<(String, String)>,
    cancel: CancellationToken,
    progress: Option<ProgressSink>,
    observer: Option<Observer>,
    gate: Option<Gate>,
}

impl Git {
    pub fn new(binary: Arc<GitBinary>, cwd: impl Into<PathBuf>) -> Self {
        Self {
            binary,
            cwd: cwd.into(),
            env: Vec::new(),
            config: Vec::new(),
            cancel: CancellationToken::new(),
            progress: None,
            observer: None,
            gate: None,
        }
    }

    /// The same context in another directory.
    pub fn at(&self, cwd: impl Into<PathBuf>) -> Self {
        Self {
            cwd: cwd.into(),
            ..self.clone()
        }
    }

    /// Cancelling the token stops the running command and prevents the next ones from starting.
    pub fn with_cancel(&self, cancel: CancellationToken) -> Self {
        Self {
            cancel,
            ..self.clone()
        }
    }

    pub fn with_progress(&self, sink: impl Fn(Progress) + Send + Sync + 'static) -> Self {
        Self {
            progress: Some(Arc::new(sink)),
            ..self.clone()
        }
    }

    /// Reports the progress of work done outside of git, if someone listens.
    pub(crate) fn report(&self, progress: Progress) {
        if let Some(sink) = &self.progress {
            sink(progress);
        }
    }

    /// Fails if the operation was cancelled. For long work between two commands.
    pub(crate) fn check_cancelled(&self) -> crate::Result<()> {
        if self.cancel.is_cancelled() {
            return Err(crate::GitError::new(
                crate::GitErrorKind::Cancelled,
                "the operation was cancelled",
            ));
        }
        Ok(())
    }

    pub fn with_observer(&self, observer: Observer) -> Self {
        Self {
            observer: Some(observer),
            ..self.clone()
        }
    }

    /// Guards every command of this handle, and of those made from it for other directories.
    pub fn with_gate(&self, gate: Gate) -> Self {
        Self {
            gate: Some(gate),
            ..self.clone()
        }
    }

    /// Sets a variable for all commands, over the defaults of the runner. This is how the host
    /// installs its askpass and editor programs. Values are never logged.
    pub fn with_env(&self, key: impl AsRef<OsStr>, value: impl AsRef<OsStr>) -> Self {
        let mut git = self.clone();
        git.env
            .push((key.as_ref().to_owned(), value.as_ref().to_owned()));
        git
    }

    /// Sets a configuration variable for all commands, over the user's configuration. It is not
    /// shown in the logged commands; for a visible one, use [`Cmd::config`].
    pub fn with_config(&self, key: &str, value: &str) -> Self {
        let mut git = self.clone();
        git.config.push((key.to_owned(), value.to_owned()));
        git
    }

    /// The value of an environment variable as git sees it.
    pub(crate) fn var(&self, name: &str) -> Option<OsString> {
        self.env
            .iter()
            .rev()
            .find_map(|(key, value)| (key == name).then(|| value.clone()))
            .or_else(|| std::env::var_os(name))
    }

    pub fn cwd(&self) -> &Path {
        &self.cwd
    }

    pub fn binary(&self) -> &GitBinary {
        &self.binary
    }

    pub fn version(&self) -> &GitVersion {
        self.binary.version()
    }

    pub fn supports(&self, feature: Feature) -> bool {
        self.binary.version().supports(feature)
    }

    /// Fails with [`Unsupported`](crate::GitErrorKind::Unsupported) if this git is too old.
    pub fn require(&self, feature: Feature) -> crate::Result<()> {
        self.binary.version().require(feature)
    }

    /// Whether a subcommand is installed, such as `lfs`, `svn` or `filter-repo`.
    pub async fn has_subcommand(&self, name: &str) -> crate::Result<bool> {
        self.binary.has_subcommand(self, name).await
    }

    /// Starts building a command that does not change the repository.
    pub fn read(&self, subcommand: &str) -> Cmd {
        Cmd::new(self.clone(), CommandMode::Read, subcommand)
    }

    /// Starts building a command that may change the repository or its configuration.
    pub fn write(&self, subcommand: &str) -> Cmd {
        Cmd::new(self.clone(), CommandMode::Write, subcommand)
    }
}

impl std::fmt::Debug for Git {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Git")
            .field("cwd", &self.cwd)
            .field("version", self.version())
            .finish_non_exhaustive()
    }
}
