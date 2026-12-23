//! Running any git command, for the integrated console and for what has no screen yet.
//!
//! Commands that can change something get a restore point. Those whose effects it would not cover
//! need a confirmation. This is a safety net, not a sandbox: the user is on their own machine.

use std::{ops::ControlFlow, sync::Mutex, time::Duration};

use git_core::{
    Git, GitError,
    runner::{CommandMode, StreamEvent},
    text,
    undo::{AtRisk, SnapshotRequest},
};
use serde::Serialize;
use ts_rs::TS;

use super::State;
use crate::{
    error::{AppError, AppErrorKind, AppResult},
    events::{AppEvent, EventSink},
    ids::{OpId, RepoId},
    prompt::{EditorFallback, EditorPlan, binding::Reach},
    state::AppState,
};

/// Beyond this, the output is cut.
const MAX_OUTPUT: usize = 8 * 1024 * 1024;

const FLUSH_INTERVAL: Duration = Duration::from_millis(50);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ConsoleStream {
    Stdout,
    Stderr,
}

/// Some lines that a console command printed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ConsoleOutput {
    pub op_id: OpId,
    pub stream: ConsoleStream,
    /// Whole lines, each ending with a line break.
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ConsoleResult {
    pub exit_code: i32,
    /// Whether the end of the output is missing.
    pub truncated: bool,
}

/// Runs `git` with these arguments, without a shell. The output comes with `console:output`. A
/// failure of git is a result, with its exit code.
///
/// Fails with `confirmationRequired` if the command can lose something for good, and with
/// `unsupported` if the current state cannot be recorded. With `confirmed`, it runs anyway, without
/// a restore point.
#[tauri::command]
pub async fn console_run(
    state: State<'_>,
    repo_id: RepoId,
    op_id: OpId,
    args: Vec<String>,
    confirmed: bool,
) -> AppResult<ConsoleResult> {
    run(&state, &repo_id, op_id, args, confirmed).await
}

pub async fn run(
    state: &AppState,
    repo_id: &RepoId,
    op_id: OpId,
    args: Vec<String>,
    confirmed: bool,
) -> AppResult<ConsoleResult> {
    let mut line = Line::parse(args)?;
    let alias = state
        .read(repo_id, "console_run")
        .run(|git| {
            let line = line.clone();
            async move { line.alias(&git).await }
        })
        .await?;
    let risk = match &alias {
        None => line.risk(),
        // Any program.
        Some(alias) if alias.starts_with('!') => Risk::Unprotected,
        Some(alias) => {
            let words = alias.split_whitespace().map(str::to_owned);
            let expanded = words.chain(line.args.iter().cloned()).collect();
            Line::parse(expanded).map_or(Risk::Unprotected, |line| line.risk())
        }
    };
    if risk == Risk::Unprotected && !confirmed {
        return Err(AppError::new(
            AppErrorKind::ConfirmationRequired,
            "the effects of this command cannot be undone",
        ));
    }

    let job = match risk {
        Risk::Read => state.read(repo_id, "console_run"),
        _ => state.write(repo_id, "console_run"),
    };
    let job = job
        .op(Some(op_id.clone()))
        .editor(EditorPlan::new(EditorFallback::Ask));
    let job = if CONTACTS_REMOTES.contains(&&*line.subcommand) {
        job.reaching(Reach::Repository)
    } else {
        job
    };
    let job = if risk == Risk::Protected && !confirmed {
        const REFS: [&str; 4] = ["refs/heads/", "refs/tags/", "refs/remotes/", "refs/stash"];
        let request = if state.is_bare(repo_id)? {
            SnapshotRequest::refs("console", REFS)
        } else {
            SnapshotRequest::worktree("console")
                .with_refs(REFS)
                .at_risk(line.at_risk())
        };
        job.undoable(request.detail(line.subcommand.clone()))
    } else {
        job
    };
    if risk != Risk::Read {
        line.mode = CommandMode::Write;
    }

    let truncated = Mutex::new(false);
    let result = job
        .run(|git| execute(git, line, &op_id, &*state.sink, &truncated))
        .await;
    let exit_code = match result {
        Ok(()) => 0,
        Err(error) if error.is_cancelled() => return Err(error),
        // Its messages were printed already.
        Err(AppError {
            exit_code: Some(code),
            ..
        }) => code,
        Err(error) => return Err(error),
    };
    let truncated = *crate::lock(&truncated);
    Ok(ConsoleResult {
        exit_code,
        truncated,
    })
}

async fn execute(
    git: Git,
    line: Line,
    op_id: &OpId,
    sink: &dyn EventSink,
    truncated: &Mutex<bool>,
) -> git_core::Result<()> {
    let mode = line.mode;
    let command = match mode {
        CommandMode::Read => git.read(&line.subcommand),
        CommandMode::Write => git.write(&line.subcommand),
    };
    let command = line
        .config
        .iter()
        .fold(command.args(&line.args), |command, (key, value)| {
            command.config(key, value)
        });

    let pending: Mutex<Vec<ConsoleOutput>> = Mutex::default();
    let mut size = 0;
    let on_event = |event: StreamEvent<'_>| {
        let (stream, line) = match event {
            StreamEvent::Stdout(line) => (ConsoleStream::Stdout, line),
            StreamEvent::Stderr(line) => (ConsoleStream::Stderr, line),
        };
        size += line.len() + 1;
        if size > MAX_OUTPUT {
            *crate::lock(truncated) = true;
            // Stopping a write in the middle is worse than ignoring what it prints.
            return match mode {
                CommandMode::Read => ControlFlow::Break(()),
                CommandMode::Write => ControlFlow::Continue(()),
            };
        }
        let mut pending = crate::lock(&pending);
        let text = text::lossy(line);
        match pending.last_mut() {
            Some(last) if last.stream == stream => {
                last.text.push_str(&text);
                last.text.push('\n');
            }
            _ => pending.push(ConsoleOutput {
                op_id: op_id.clone(),
                stream,
                text: text + "\n",
            }),
        }
        ControlFlow::Continue(())
    };
    let flush = || {
        for output in std::mem::take(&mut *crate::lock(&pending)) {
            sink.emit(AppEvent::ConsoleOutput(output));
        }
    };
    let running = command.stream(b'\n', on_event);
    tokio::pin!(running);
    let result = loop {
        tokio::select! {
            result = &mut running => break result,
            () = tokio::time::sleep(FLUSH_INTERVAL) => flush(),
        }
    };
    flush();
    result.map(|_| ())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Risk {
    /// Changes nothing.
    Read,
    /// A restore point covers what it changes in the repository.
    Protected,
    /// Can lose something that a restore point does not keep.
    Unprotected,
}

#[derive(Debug, Clone)]
struct Line {
    config: Vec<(String, String)>,
    subcommand: String,
    args: Vec<String>,
    mode: CommandMode,
}

/// They can use the secrets stored for the remotes. For any other command, the user is asked.
const CONTACTS_REMOTES: &[&str] = &[
    "fetch",
    "lfs",
    "ls-remote",
    "pull",
    "push",
    "remote",
    "submodule",
];

/// These never change anything, whatever their options, except `--output`.
const READ_ONLY: &[&str] = &[
    "annotate",
    "blame",
    "cat-file",
    "check-attr",
    "check-ignore",
    "check-mailmap",
    "check-ref-format",
    "cherry",
    "count-objects",
    "describe",
    "diff",
    "diff-files",
    "diff-index",
    "diff-tree",
    "for-each-ref",
    "grep",
    "help",
    "log",
    "ls-files",
    "ls-remote",
    "ls-tree",
    "merge-base",
    "name-rev",
    "range-diff",
    "rev-list",
    "rev-parse",
    "shortlog",
    "show",
    "show-branch",
    "show-ref",
    "status",
    "var",
    "verify-commit",
    "verify-tag",
    "version",
    "whatchanged",
];

/// Read-only with these first arguments.
const READ_ONLY_FORMS: &[(&str, &[&str])] = &[
    ("bisect", &["log", "view", "visualize"]),
    (
        "branch",
        &[
            "",
            "-a",
            "-r",
            "-v",
            "-vv",
            "--all",
            "--list",
            "--show-current",
            "-l",
        ],
    ),
    ("bundle", &["list-heads", "verify"]),
    (
        "config",
        &[
            "--get",
            "--get-all",
            "--get-regexp",
            "--list",
            "-l",
            "get",
            "list",
        ],
    ),
    ("lfs", &["env", "ls-files", "status", "version"]),
    ("notes", &["", "list", "show"]),
    ("reflog", &["", "exists", "list", "show"]),
    ("remote", &["", "-v", "--verbose", "get-url", "show"]),
    ("stash", &["list", "show"]),
    ("submodule", &["", "status", "summary"]),
    ("tag", &["", "-l", "--list", "-n"]),
    ("worktree", &["list"]),
];

/// They delete ignored files, objects, other worktrees..., or rewrite the refs in a way that
/// restore points themselves do not survive.
const UNPROTECTED: &[&str] = &[
    "fast-import",
    "filter-branch",
    "filter-repo",
    "gc",
    "maintenance",
    "pack-refs",
    "prune",
    "prune-packed",
    "push",
    "read-tree",
    "receive-pack",
    "reflog",
    "repack",
    "replace",
    "send-pack",
    "update-ref",
    "worktree",
];

impl Line {
    fn parse(args: Vec<String>) -> AppResult<Self> {
        let mut args = args.into_iter();
        let mut config = Vec::new();
        let subcommand = loop {
            let Some(arg) = args.next() else {
                return Err(GitError::invalid("no git command").into());
            };
            match arg.as_str() {
                "--no-pager" | "-P" => {}
                "-c" => {
                    let setting = args.next().unwrap_or_default();
                    // Without a value, a setting is true.
                    let (key, value) = setting.split_once('=').unwrap_or((&setting, "true"));
                    config.push((key.to_owned(), value.to_owned()));
                }
                "--version" => break "version".to_owned(),
                // `-C`, `--git-dir`... would work on another repository than the one of the
                // console, without its restore points.
                option if option.starts_with('-') => {
                    let message = format!("'{option}' cannot be used here");
                    return Err(GitError::invalid(message).into());
                }
                _ => break arg,
            }
        };
        Ok(Self {
            config,
            subcommand,
            args: args.collect(),
            mode: CommandMode::Read,
        })
    }

    /// What the command stands for, if it is an alias.
    async fn alias(&self, git: &Git) -> git_core::Result<Option<String>> {
        // Git ignores the aliases that have the name of one of its commands.
        let is_known = READ_ONLY.contains(&self.subcommand.as_str())
            || READ_ONLY_FORMS
                .iter()
                .any(|(name, _)| *name == self.subcommand);
        if is_known || self.subcommand.contains(['.', '=', '\n']) {
            return Ok(None);
        }
        let name = format!("alias.{}", self.subcommand);
        let given = self.config.iter().rev();
        let mut given = given.filter(|(key, _)| key.eq_ignore_ascii_case(&name));
        if let Some((_, value)) = given.next() {
            return Ok(Some(value.clone()));
        }
        let output = git
            .read("config")
            .arg("--get")
            .arg(name)
            .ok_codes(&[0, 1])
            .run()
            .await?;
        Ok(output.success().then(|| output.text()))
    }

    fn risk(&self) -> Risk {
        // Settings can name programs to run, but the user could as well run them.
        let command = self.subcommand.as_str();
        let first = self.args.first().map_or("", String::as_str);
        let has_output = self.args.iter().any(|arg| arg.starts_with("--output"));
        if has_output {
            return Risk::Unprotected;
        }
        if READ_ONLY.contains(&command) {
            return Risk::Read;
        }
        if let Some((_, forms)) = READ_ONLY_FORMS.iter().find(|(name, _)| *name == command) {
            // `git branch -v -D main`
            let is_read = match command {
                "branch" | "tag" if !self.args.is_empty() => {
                    self.args.iter().all(|arg| forms.contains(&arg.as_str()))
                }
                _ => forms.contains(&first),
            };
            if is_read {
                return Risk::Read;
            }
        }
        let has = |names: &[&str]| self.args.iter().any(|arg| names.contains(&arg.as_str()));
        let has_letter = |letters: &[char]| {
            self.args.iter().any(|arg| {
                arg.strip_prefix('-')
                    .is_some_and(|arg| !arg.starts_with('-') && arg.contains(letters))
            })
        };
        match command {
            "worktree" if matches!(first, "add" | "lock" | "unlock" | "repair") => Risk::Protected,
            _ if UNPROTECTED.contains(&command) => Risk::Unprotected,
            // Ignored files, and other repositories.
            "clean" if has_letter(&['x', 'X']) || self.count_force() > 1 => Risk::Unprotected,
            "submodule" if matches!(first, "deinit" | "update" | "foreach") => Risk::Unprotected,
            // Their settings are not recorded.
            "config" | "remote" => Risk::Unprotected,
            "checkout" | "switch" | "merge" | "pull"
                if has(&["--recurse-submodules", "--overwrite-ignore"]) =>
            {
                Risk::Unprotected
            }
            _ => Risk::Protected,
        }
    }

    /// Any command that is not known to respect untracked files can delete them.
    fn at_risk(&self) -> AtRisk {
        const RESPECTFUL: &[&str] = &[
            "add",
            "am",
            "bisect",
            "branch",
            "cherry-pick",
            "commit",
            "fetch",
            "merge",
            "notes",
            "pull",
            "rebase",
            "revert",
            "tag",
        ];
        if RESPECTFUL.contains(&self.subcommand.as_str()) {
            AtRisk::Tracked
        } else {
            AtRisk::Everything
        }
    }

    fn count_force(&self) -> usize {
        let count = |arg: &String| match arg.strip_prefix("--") {
            Some(long) => usize::from(long == "force"),
            None if arg.starts_with('-') => arg.matches('f').count(),
            None => 0,
        };
        self.args.iter().map(count).sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn risk(line: &str) -> Risk {
        let args = line.split(' ').map(str::to_owned).collect();
        Line::parse(args).unwrap().risk()
    }

    #[test]
    fn risks() {
        for line in [
            "status",
            "log -p --all",
            "branch",
            "branch -a -v",
            "stash list",
            "config --get a.b",
            "remote -v",
            "worktree list",
            "-c a.b=c --no-pager diff",
            "--version",
            "tag -l",
            "tag",
        ] {
            assert_eq!(risk(line), Risk::Read, "{line}");
        }
        for line in [
            "commit -m x",
            "reset --hard",
            "clean -fd",
            "branch -D a",
            "branch -v -D a",
            "tag a",
            "stash drop",
            "stash",
            "stash -u",
            "bisect",
            "rebase -i HEAD~2",
            "worktree add ../b",
            "tag -d a",
            "bisect start",
        ] {
            assert_eq!(risk(line), Risk::Protected, "{line}");
        }
        for line in [
            "clean -fdx",
            "clean -ffd",
            "clean -X --force",
            "push --force",
            "gc --prune=now",
            "reflog expire --all",
            "worktree remove -f a",
            "update-ref -d refs/jsi-git/undo/1",
            "submodule deinit -f .",
            "config a.b c",
            "diff --output=a.txt",
            "remote remove origin",
        ] {
            assert_eq!(risk(line), Risk::Unprotected, "{line}");
        }
    }

    #[test]
    fn another_repository_is_refused() {
        for line in [
            "-C /tmp status",
            "--git-dir=/tmp status",
            "--exec-path=/tmp log",
            "",
            "-p log",
        ] {
            let args = line.split(' ').map(str::to_owned).collect();
            assert!(Line::parse(args).is_err() || line.is_empty(), "{line}");
        }
        assert!(Line::parse(Vec::new()).is_err());
    }
}
