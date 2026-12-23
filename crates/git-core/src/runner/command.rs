//! Building and running one command.

use std::{
    ffi::{OsStr, OsString},
    ops::ControlFlow,
    process::{ExitStatus, Stdio},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    time::sleep_until,
};

use super::{
    CommandMode, CommandRecord, CommandResult, Git, Progress, environment,
    process::{self, KillGuard},
    progress::LineSplitter,
    redact::redact,
};
use crate::{
    error::{GitError, GitErrorKind, Result},
    path::RepoPath,
    text,
};

/// How long a cancelled command has to clean up before it is killed.
const TERMINATION_GRACE: Duration = Duration::from_secs(2);

/// How long to wait for more output once the command ended. A background process started by a hook
/// can keep the pipes open for ever.
const DRAIN_GRACE: Duration = Duration::from_millis(500);

/// Beyond this, standard error is not kept: it is only for messages.
const MAX_STDERR: usize = 1024 * 1024;

/// Commands known to accept `--end-of-options` before revisions in all supported versions.
const END_OF_OPTIONS: [&str; 7] = [
    "diff",
    "diff-index",
    "diff-tree",
    "log",
    "rev-list",
    "rev-parse",
    "show",
];

/// What a finished command printed.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Output {
    /// `None` if a signal ended it.
    pub exit_code: Option<i32>,
    pub stdout: Vec<u8>,
    /// Messages, without the progress lines if progress was requested.
    pub stderr: String,
    /// Whether the command was stopped by [`Cmd::max_stdout`] or by the callback of
    /// [`Cmd::stream`].
    pub truncated: bool,
}

impl Output {
    pub fn success(&self) -> bool {
        self.exit_code == Some(0)
    }

    /// Standard output as text, without the final line break.
    pub fn text(&self) -> String {
        let text = text::lossy(&self.stdout);
        let end = text.strip_suffix('\n').map_or(text.len(), |text| {
            text.strip_suffix('\r').unwrap_or(text).len()
        });
        text[..end].to_owned()
    }

    /// Fields of an output where each one is followed by NUL.
    pub fn nul_fields(&self) -> impl Iterator<Item = &[u8]> {
        let body = self.stdout.strip_suffix(b"\0").unwrap_or(&self.stdout);
        body.split(|byte| *byte == 0)
            .take(if body.is_empty() && self.stdout.is_empty() {
                0
            } else {
                usize::MAX
            })
    }
}

/// What [`Cmd::stream`] reports while the command runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamEvent<'a> {
    /// A record of standard output, without its separator.
    Stdout(&'a [u8]),
    /// A line of standard error.
    Stderr(&'a [u8]),
}

/// A command being built. The final order is always
/// `git <config> <subcommand> <args> <revisions> -- <paths>`, whatever the order of the calls.
#[derive(Clone)]
#[must_use = "a command does nothing until it is run"]
pub struct Cmd {
    git: Git,
    mode: CommandMode,
    config: Vec<(String, String)>,
    subcommand: String,
    args: Vec<OsString>,
    revs: Vec<OsString>,
    paths: Option<Vec<OsString>>,
    literal_pathspecs: bool,
    env: Vec<(OsString, OsString)>,
    stdin: Option<Vec<u8>>,
    /// Arguments that must not be logged.
    secrets: Vec<OsString>,
    ok_codes: Vec<i32>,
    max_stdout: usize,
    progress: bool,
    /// A mistake found while building, reported when running.
    error: Option<GitError>,
}

impl Cmd {
    pub(super) fn new(git: Git, mode: CommandMode, subcommand: &str) -> Self {
        Self {
            git,
            mode,
            config: Vec::new(),
            subcommand: subcommand.to_owned(),
            args: Vec::new(),
            revs: Vec::new(),
            paths: None,
            literal_pathspecs: false,
            env: Vec::new(),
            stdin: None,
            secrets: Vec::new(),
            ok_codes: vec![0],
            max_stdout: usize::MAX,
            progress: false,
            error: None,
        }
    }

    /// Adds an option, or a trusted value. Attach user text to its option (`--author=<text>`), and
    /// use [`revs`](Self::revs) and [`paths`](Self::paths) for the rest.
    pub fn arg(mut self, arg: impl AsRef<OsStr>) -> Self {
        self.args.push(arg.as_ref().to_owned());
        self
    }

    pub fn args<A: AsRef<OsStr>>(mut self, args: impl IntoIterator<Item = A>) -> Self {
        self.args
            .extend(args.into_iter().map(|arg| arg.as_ref().to_owned()));
        self
    }

    /// Like [`arg`](Self::arg), for a value that must not appear in logs or errors, such as a
    /// password written to the configuration.
    pub fn secret_arg(mut self, arg: impl AsRef<OsStr>) -> Self {
        self.secrets.push(arg.as_ref().to_owned());
        self.arg(arg)
    }

    pub fn arg_if(self, condition: bool, arg: impl AsRef<OsStr>) -> Self {
        if condition { self.arg(arg) } else { self }
    }

    /// Adds `<option><value>` if there is a value, as in `opt("--author=", author)`.
    pub fn opt(self, option: &str, value: Option<impl std::fmt::Display>) -> Self {
        match value {
            Some(value) => self.arg(format!("{option}{value}")),
            None => self,
        }
    }

    /// Adds revisions, ranges, ref names, or any other positional value placed before the paths.
    pub fn revs<A: AsRef<OsStr>>(mut self, revs: impl IntoIterator<Item = A>) -> Self {
        for rev in revs {
            let rev = rev.as_ref();
            // The types of `validate` exclude this already.
            if rev.as_encoded_bytes().starts_with(b"-") {
                self.error.get_or_insert_with(|| {
                    GitError::invalid(format!("'{}' would be an option", rev.to_string_lossy()))
                });
            }
            self.revs.push(rev.to_owned());
        }
        self
    }

    pub fn rev(self, rev: impl AsRef<OsStr>) -> Self {
        self.revs([rev])
    }

    /// Limits the command to these exact paths: `*` and `:` are ordinary characters.
    ///
    /// An empty list still writes `--`, which tells git that what precedes is not a file. For most
    /// commands that means *all files*: return early if the user selected nothing.
    ///
    /// The length of a command line is limited, to 32k characters on Windows. For a list of any
    /// size, use [`paths_from_stdin`](Self::paths_from_stdin).
    pub fn paths<'a>(mut self, paths: impl IntoIterator<Item = &'a RepoPath>) -> Self {
        let mut list = Vec::new();
        for path in paths {
            match path.to_os_string() {
                Ok(path) => list.push(path),
                Err(error) => {
                    self.error.get_or_insert(error);
                }
            }
        }
        self.literal_pathspecs |= !list.is_empty();
        self.paths = Some(list);
        self
    }

    /// Limits the command to these pathspecs, in which globs and magic such as `:(exclude)` apply.
    /// For exact files, use [`paths`](Self::paths).
    pub fn pathspecs<A: AsRef<OsStr>>(mut self, pathspecs: impl IntoIterator<Item = A>) -> Self {
        let list = pathspecs.into_iter().map(|spec| spec.as_ref().to_owned());
        self.paths = Some(list.collect());
        self.literal_pathspecs = false;
        self
    }

    /// Like [`paths`](Self::paths) for a list of any size, with the commands that have
    /// `--pathspec-from-file`: add, checkout, commit, reset, restore, rm, stash push.
    pub fn paths_from_stdin<'a>(mut self, paths: impl IntoIterator<Item = &'a RepoPath>) -> Self {
        let mut list = Vec::new();
        for path in paths {
            list.extend_from_slice(path.as_bytes());
            list.push(0);
        }
        self.literal_pathspecs = true;
        self.args(["--pathspec-from-file=-", "--pathspec-file-nul"])
            .stdin(list)
    }

    /// Sets a configuration variable for this command, shown as `-c key=value`.
    pub fn config(mut self, key: &str, value: impl Into<String>) -> Self {
        self.config.push((key.to_owned(), value.into()));
        self
    }

    pub fn env(mut self, key: impl AsRef<OsStr>, value: impl AsRef<OsStr>) -> Self {
        self.env
            .push((key.as_ref().to_owned(), value.as_ref().to_owned()));
        self
    }

    pub fn stdin(mut self, data: impl Into<Vec<u8>>) -> Self {
        self.stdin = Some(data.into());
        self
    }

    /// Exit codes that are not failures, for commands that answer through them. `[0]` by default.
    pub fn ok_codes(mut self, codes: &[i32]) -> Self {
        self.ok_codes = codes.to_vec();
        self
    }

    /// Stops the command once it has printed more than this. See [`Output::truncated`].
    pub fn max_stdout(mut self, bytes: usize) -> Self {
        self.max_stdout = bytes;
        self
    }

    /// Reports progress, if the handle has somewhere to report it. Only for commands that have a
    /// `--progress` option.
    pub fn progress(mut self) -> Self {
        if self.git.progress.is_some() {
            self.progress = true;
            self.args.insert(0, "--progress".into());
        }
        self
    }

    /// Reports the progress lines of a command that prints them without being asked, like rebase.
    pub fn implicit_progress(mut self) -> Self {
        self.progress = self.git.progress.is_some();
        self
    }

    /// Runs the command, and fails if its exit code is not among [`ok_codes`](Self::ok_codes).
    pub async fn run(self) -> Result<Output> {
        let ok_codes = self.ok_codes.clone();
        let subcommand = self.subcommand.clone();
        let line = self.command_line();
        let output = self.output().await?;
        check(&ok_codes, &subcommand, line, output)
    }

    /// Runs the command and leaves the exit code to the caller. Fails only if git cannot run, or if
    /// it is cancelled.
    pub async fn output(self) -> Result<Output> {
        let limit = self.max_stdout;
        let mut stdout = Vec::new();
        let mut output = self
            .drive(
                &mut |chunk| {
                    let room = limit - stdout.len();
                    stdout.extend_from_slice(&chunk[..chunk.len().min(room)]);
                    if chunk.len() > room {
                        ControlFlow::Break(())
                    } else {
                        ControlFlow::Continue(())
                    }
                },
                &mut |_| ControlFlow::Continue(()),
            )
            .await?;
        output.stdout = stdout;
        Ok(output)
    }

    /// Runs the command and hands its output over as it comes, without keeping it. Standard output
    /// is cut at each `separator`, `b'\n'` or `0`. Returning [`ControlFlow::Break`] stops the
    /// command, which is then a success. Otherwise fails like [`run`](Self::run).
    pub async fn stream(
        self,
        separator: u8,
        on_event: impl FnMut(StreamEvent<'_>) -> ControlFlow<()> + Send,
    ) -> Result<Output> {
        let ok_codes = self.ok_codes.clone();
        let subcommand = self.subcommand.clone();
        let line = self.command_line();
        // Both callbacks need it, but they never run at the same time.
        let on_event = std::sync::Mutex::new(on_event);
        let emit = |event: StreamEvent<'_>| {
            let mut on_event = on_event
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            on_event(event)
        };

        let mut pending: Vec<u8> = Vec::new();
        let output = self
            .drive(
                &mut |mut chunk| {
                    while let Some(end) = chunk.iter().position(|byte| *byte == separator) {
                        let record = if pending.is_empty() {
                            &chunk[..end]
                        } else {
                            pending.extend_from_slice(&chunk[..end]);
                            &pending
                        };
                        emit(StreamEvent::Stdout(record))?;
                        pending.clear();
                        chunk = &chunk[end + 1..];
                    }
                    pending.extend_from_slice(chunk);
                    ControlFlow::Continue(())
                },
                &mut |line| emit(StreamEvent::Stderr(line)),
            )
            .await?;
        if !output.truncated && !pending.is_empty() {
            let _ = emit(StreamEvent::Stdout(&pending));
        }
        check(&ok_codes, &subcommand, line, output)
    }

    /// The command as the user could type it, without credentials.
    pub fn command_line(&self) -> String {
        let words = self.words();
        let words = words.iter().map(|word| {
            if self.secrets.contains(word) {
                "***".to_owned()
            } else {
                quote(&word.to_string_lossy())
            }
        });
        let line: Vec<String> = std::iter::once("git".to_owned()).chain(words).collect();
        redact(&line.join(" "))
    }

    fn words(&self) -> Vec<OsString> {
        let mut words: Vec<OsString> = Vec::new();
        for (key, value) in &self.config {
            words.push("-c".into());
            words.push(format!("{key}={value}").into());
        }
        if self.literal_pathspecs {
            words.push("--literal-pathspecs".into());
        }
        words.push(self.subcommand.clone().into());
        words.extend(self.args.iter().cloned());
        if !self.revs.is_empty() && END_OF_OPTIONS.contains(&self.subcommand.as_str()) {
            words.push("--end-of-options".into());
        }
        words.extend(self.revs.iter().cloned());
        if let Some(paths) = &self.paths {
            words.push("--".into());
            words.extend(paths.iter().cloned());
        }
        words
    }

    /// Runs the command, logs it, and turns a cancellation into an error.
    async fn drive(
        self,
        on_stdout: &mut (dyn FnMut(&[u8]) -> ControlFlow<()> + Send),
        on_stderr: &mut (dyn FnMut(&[u8]) -> ControlFlow<()> + Send),
    ) -> Result<Output> {
        static NEXT_ID: AtomicU64 = AtomicU64::new(1);

        if let Some(error) = self.error {
            return Err(error);
        }
        if self.git.cancel.is_cancelled() {
            return Err(cancelled(&self));
        }
        if let Some(gate) = &self.git.gate {
            gate(&self.git.cwd)?;
        }

        let clock = Instant::now();
        let mut record = CommandRecord {
            id: NEXT_ID.fetch_add(1, Ordering::Relaxed),
            cwd: self.git.cwd.to_string_lossy().into_owned(),
            command: self.command_line(),
            mode: self.mode,
            started_at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, millis),
            result: None,
        };
        let observer = self.git.observer.clone();
        let mut report = ReportOnDrop {
            observer,
            record: &mut record,
            clock,
        };
        report.started();

        let result = self.execute(on_stdout, on_stderr).await;
        let (exit_code, stderr) = match &result {
            Ok(output) => (output.exit_code, output.stderr.clone()),
            Err(error) => (None, error.message.clone()),
        };
        let was_cancelled = matches!(&result, Err(error) if error.is(GitErrorKind::Cancelled));
        report.finished(exit_code, was_cancelled, stderr);
        result
    }

    async fn execute(
        &self,
        on_stdout: &mut (dyn FnMut(&[u8]) -> ControlFlow<()> + Send),
        on_stderr: &mut (dyn FnMut(&[u8]) -> ControlFlow<()> + Send),
    ) -> Result<Output> {
        #[allow(clippy::disallowed_methods)] // The one place allowed to.
        let mut command = tokio::process::Command::new(self.git.binary().path());
        command
            .args(self.words())
            .current_dir(&self.git.cwd)
            .stdin(if self.stdin.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        environment::configure(&mut command, self.mode, &self.git.config);
        for (key, value) in self.git.env.iter().chain(&self.env) {
            command.env(key, value);
        }
        process::configure(&mut command);

        let mut child = command.spawn().map_err(|error| self.spawn_error(error))?;
        let mut guard = KillGuard::new(&child)?;

        let stdin = child.stdin.take();
        let write_stdin = async {
            if let (Some(mut pipe), Some(data)) = (stdin, &self.stdin) {
                // Git may end without reading everything. Its exit code tells what matters.
                let _ = pipe.write_all(data).await;
                let _ = pipe.shutdown().await;
            }
        };
        tokio::pin!(write_stdin);

        let mut stdout = child.stdout.take();
        let mut stderr = child.stderr.take();
        let mut out_buffer = vec![0; 64 * 1024];
        let mut err_buffer = vec![0; 8 * 1024];
        let mut messages = Messages::new(self);

        let mut status: Option<ExitStatus> = None;
        let mut stop: Option<Stop> = None;
        let mut stdin_done = false;
        let mut deadline = far_future();

        while status.is_none() || stdout.is_some() || stderr.is_some() {
            tokio::select! {
                biased;
                () = self.git.cancel.cancelled(), if stop.is_none() => {
                    stop = Some(Stop::Cancelled);
                    guard.group.terminate();
                    deadline = tokio::time::Instant::now() + TERMINATION_GRACE;
                }
                () = sleep_until(deadline), if stop.is_some() || status.is_some() => {
                    if status.is_some() {
                        // Something in the background still holds the pipes.
                        break;
                    }
                    guard.group.kill();
                    let _ = child.start_kill();
                    deadline = far_future();
                }
                read = read(&mut stdout, &mut out_buffer), if stdout.is_some() => {
                    let read = read?;
                    if status.is_some() {
                        deadline = tokio::time::Instant::now() + DRAIN_GRACE;
                    }
                    if read == 0 {
                        stdout = None;
                    } else if stop.is_none() && on_stdout(&out_buffer[..read]).is_break() {
                        stop = Some(Stop::Enough);
                        guard.group.terminate();
                        deadline = tokio::time::Instant::now() + TERMINATION_GRACE;
                    }
                }
                read = read(&mut stderr, &mut err_buffer), if stderr.is_some() => {
                    let read = read?;
                    if status.is_some() {
                        deadline = tokio::time::Instant::now() + DRAIN_GRACE;
                    }
                    if read == 0 {
                        stderr = None;
                    } else if messages.push(&err_buffer[..read], on_stderr).is_break()
                        && stop.is_none()
                    {
                        stop = Some(Stop::Enough);
                        guard.group.terminate();
                        deadline = tokio::time::Instant::now() + TERMINATION_GRACE;
                    }
                }
                () = &mut write_stdin, if !stdin_done => stdin_done = true,
                exited = child.wait(), if status.is_none() => {
                    status = Some(exited?);
                    if stop.is_some() {
                        // The leader is gone, but a hook or a helper may have ignored the request.
                        guard.group.kill();
                        break;
                    }
                    deadline = tokio::time::Instant::now() + DRAIN_GRACE;
                }
            }
        }
        guard.armed = false;

        if stop == Some(Stop::Cancelled) {
            return Err(cancelled(self));
        }
        Ok(Output {
            exit_code: status.and_then(|status| status.code()),
            stdout: Vec::new(),
            stderr: messages.finish(on_stderr),
            truncated: stop == Some(Stop::Enough),
        })
    }

    fn spawn_error(&self, error: std::io::Error) -> GitError {
        // A missing directory and a missing program give the same system error.
        let error = if !self.git.cwd.is_dir() {
            GitError::new(
                GitErrorKind::DirectoryNotFound,
                format!("'{}' is not a directory", self.git.cwd.display()),
            )
        } else if error.kind() == std::io::ErrorKind::NotFound {
            GitError::new(
                GitErrorKind::GitNotFound,
                format!("cannot run '{}'", self.git.binary().path().display()),
            )
        } else {
            error.into()
        };
        error.with_command(self.command_line())
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Stop {
    Cancelled,
    Enough,
}

/// Standard error, with the progress taken out.
struct Messages<'a> {
    cmd: &'a Cmd,
    splitter: LineSplitter,
    kept: String,
}

impl<'a> Messages<'a> {
    fn new(cmd: &'a Cmd) -> Self {
        Self {
            cmd,
            splitter: LineSplitter::default(),
            kept: String::new(),
        }
    }

    fn push(
        &mut self,
        chunk: &[u8],
        on_line: &mut (dyn FnMut(&[u8]) -> ControlFlow<()> + Send),
    ) -> ControlFlow<()> {
        let mut flow = ControlFlow::Continue(());
        let (cmd, kept) = (self.cmd, &mut self.kept);
        self.splitter.push(chunk, |line| {
            if flow.is_continue() {
                flow = keep_message(cmd, kept, line, on_line);
            }
        });
        flow
    }

    fn finish(mut self, on_line: &mut (dyn FnMut(&[u8]) -> ControlFlow<()> + Send)) -> String {
        self.splitter.finish(|line| {
            let _ = keep_message(self.cmd, &mut self.kept, line, on_line);
        });
        redact(&self.kept)
    }
}

fn keep_message(
    cmd: &Cmd,
    kept: &mut String,
    line: &[u8],
    on_line: &mut (dyn FnMut(&[u8]) -> ControlFlow<()> + Send),
) -> ControlFlow<()> {
    let text = text::lossy(line);
    if let Some(sink) = cmd.git.progress.as_ref().filter(|_| cmd.progress)
        && let Some(progress) = Progress::parse(&text)
    {
        sink(progress);
        return ControlFlow::Continue(());
    }
    if kept.len() < MAX_STDERR {
        kept.push_str(&text);
        kept.push('\n');
    }
    on_line(line)
}

/// Reports the end of a command even if its future is dropped.
struct ReportOnDrop<'a> {
    observer: Option<super::Observer>,
    record: &'a mut CommandRecord,
    clock: Instant,
}

impl ReportOnDrop<'_> {
    fn started(&self) {
        if let Some(observer) = &self.observer {
            observer(self.record);
        }
    }

    fn finished(&mut self, exit_code: Option<i32>, cancelled: bool, stderr: String) {
        if let Some(observer) = self.observer.take() {
            self.record.result = Some(CommandResult {
                duration_ms: millis(self.clock.elapsed()),
                exit_code,
                cancelled,
                stderr,
            });
            observer(self.record);
        }
    }
}

impl Drop for ReportOnDrop<'_> {
    fn drop(&mut self) {
        self.finished(None, true, String::new());
    }
}

async fn read(
    pipe: &mut Option<impl AsyncRead + Unpin>,
    buffer: &mut [u8],
) -> std::io::Result<usize> {
    match pipe {
        Some(pipe) => pipe.read(buffer).await,
        None => Ok(0),
    }
}

fn check(ok_codes: &[i32], subcommand: &str, line: String, output: Output) -> Result<Output> {
    if output.truncated
        || output
            .exit_code
            .is_some_and(|code| ok_codes.contains(&code))
    {
        return Ok(output);
    }
    // Enough to find why it failed, whatever the size of the output.
    let start = &output.stdout[..output.stdout.len().min(MAX_STDERR)];
    let stdout = redact(&text::lossy(start));
    Err(GitError::from_exit(
        subcommand,
        line,
        output.exit_code,
        &stdout,
        &output.stderr,
    ))
}

fn cancelled(cmd: &Cmd) -> GitError {
    GitError::new(GitErrorKind::Cancelled, "the operation was cancelled")
        .with_command(cmd.command_line())
}

fn millis(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

fn far_future() -> tokio::time::Instant {
    tokio::time::Instant::now() + Duration::from_secs(365 * 24 * 3600)
}

/// Quotes a word for a POSIX shell, which includes Git Bash.
fn quote(word: &str) -> String {
    let plain = |c: char| c.is_alphanumeric() || "-_=+./:@,%^".contains(c);
    if !word.is_empty() && word.chars().all(plain) {
        return word.to_owned();
    }
    format!("'{}'", word.replace('\'', r"'\''"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quoting() {
        assert_eq!(quote("--format=%H"), "--format=%H");
        assert_eq!(quote("it's here"), r"'it'\''s here'");
        assert_eq!(quote(""), "''");
        assert_eq!(quote("a\nb"), "'a\nb'");
    }

    #[test]
    fn nul_separated_fields() {
        let fields = |stdout: &[u8]| {
            let output = Output {
                stdout: stdout.to_vec(),
                ..Output::default()
            };
            output.nul_fields().map(<[u8]>::to_vec).collect::<Vec<_>>()
        };
        assert_eq!(fields(b""), Vec::<Vec<u8>>::new());
        assert_eq!(fields(b"\0"), [b""]);
        assert_eq!(fields(b"a\0\0b\0"), [&b"a"[..], b"", b"b"]);
        assert_eq!(fields(b"a\0b"), [b"a", b"b"]);
    }
}
