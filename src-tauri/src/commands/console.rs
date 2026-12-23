//! Running any git command, for the integrated console and for what has no screen yet.
//!
//! Commands that can change something get a restore point. Those whose effects it would not cover
//! need a confirmation. This is a safety net, not a sandbox: the user is on their own machine.
//!
//! One loss is accepted without a confirmation. Ignored files are expendable to git: `checkout`,
//! `switch`, `reset --hard`, `merge`, `rebase`, `cherry-pick`, `pull`... silently overwrite one that
//! the other revision tracks, and no restore point has it. The screens of the app do the same, and
//! asking for every such command would defeat undoing instead of confirming.

use std::{
    collections::HashSet,
    ops::ControlFlow,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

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
/// `unsupported` if the current state cannot be recorded. With `confirmed`, it runs anyway, with a
/// restore point of what can be recorded.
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
    let (aliases, commands) = state
        .read(repo_id, "console_run")
        .run(|git| {
            let line = line.clone();
            async move { line.aliases(&git).await }
        })
        .await?;
    let (risk, runs) = line.effective(&aliases, &commands, 0);
    if risk == Risk::Unprotected && !confirmed {
        return Err(AppError::new(
            AppErrorKind::ConfirmationRequired,
            "the effects of this command cannot be undone",
        ));
    }

    // A push loses nothing here, and a mirror push would publish the restore point.
    let request = if risk == Risk::Read || matches!(runs.as_str(), "push" | "send-pack") {
        None
    } else {
        // Notes have their own namespace, which the notes screen records too.
        const REFS: [&str; 5] = [
            "refs/heads/",
            "refs/tags/",
            "refs/remotes/",
            "refs/notes/",
            "refs/stash",
        ];
        let request = if state.is_bare(repo_id)? {
            SnapshotRequest::refs("console", REFS)
        } else {
            // Once confirmed, what cannot be saved is no reason to refuse.
            let at_risk = match confirmed {
                true => AtRisk::Paths(Vec::new()),
                false => line.at_risk(),
            };
            SnapshotRequest::worktree("console")
                .with_refs(REFS)
                .at_risk(at_risk)
        };
        Some(request.detail(line.subcommand.clone()))
    };
    if risk != Risk::Read {
        line.mode = CommandMode::Write;
    }

    let truncated = Mutex::new(false);
    let started = AtomicBool::new(false);
    let attempt = |request: Option<SnapshotRequest>| {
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
        let job = match request {
            Some(request) => job.undoable(request),
            None => job,
        };
        let (line, op_id, started, truncated) = (line.clone(), &op_id, &started, &truncated);
        job.run(move |git| {
            started.store(true, Ordering::Relaxed);
            execute(git, line, op_id, &*state.sink, truncated)
        })
    };
    let has_request = request.is_some();
    let mut result = attempt(request).await;
    // The restore point could not be taken at all, as with a damaged repository that the command
    // may be meant to repair.
    let is_refused = result.as_ref().is_err_and(|error| !error.is_cancelled());
    if confirmed && has_request && is_refused && !started.load(Ordering::Relaxed) {
        result = attempt(None).await;
    }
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
        })
        // Running another command than the one that was typed would escape its classification.
        .config("help.autocorrect", "never");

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

/// In growing order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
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
    ("replace", &["", "-l", "--list"]),
    ("stash", &["list", "show"]),
    ("submodule", &["", "status", "summary"]),
    ("tag", &["", "-l", "--list", "-n"]),
    ("worktree", &["list"]),
];

/// They delete ignored files, objects, other worktrees..., rewrite the refs in a way that restore
/// points themselves do not survive, write anywhere, or act on a server or another repository.
const UNPROTECTED: &[&str] = &[
    "fast-import",
    "filter-branch",
    "filter-repo",
    "for-each-repo",
    "gc",
    "http-push",
    "imap-send",
    "mailinfo",
    "mailsplit",
    "maintenance",
    "pack-refs",
    "prune",
    "prune-packed",
    "push",
    "read-tree",
    "receive-pack",
    "repack",
    "replace",
    "send-email",
    "send-pack",
    "submodule--helper",
    "update-ref",
    "worktree",
];

/// Git lets an alias take the name of these.
const DEPRECATED: &[&str] = &["pack-redundant", "whatchanged"];

/// The aliases, as pairs of a key and a value.
type Aliases = Vec<(String, String)>;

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

    /// The aliases and the names of the commands of git, if the command may be an alias.
    async fn aliases(&self, git: &Git) -> git_core::Result<(Aliases, HashSet<String>)> {
        let command = self.subcommand.as_str();
        let is_read = READ_ONLY.contains(&command)
            || READ_ONLY_FORMS.iter().any(|(name, _)| *name == command);
        if is_read && !DEPRECATED.contains(&command) {
            return Ok(Default::default());
        }
        let config = git.read("config");
        let config = self
            .config
            .iter()
            .fold(config, |config, (key, value)| config.config(key, value));
        let output = config
            .args(["--null", "--get-regexp", r"^alias\."])
            .ok_codes(&[0, 1])
            .run()
            .await?;
        let aliases: Aliases = output
            .nul_fields()
            .map(|entry| {
                let entry = text::lossy(entry);
                // Without a value, there is no line break.
                let (key, value) = entry.split_once('\n').unwrap_or((&entry, ""));
                (key.to_owned(), value.to_owned())
            })
            .collect();
        if aliases.is_empty() {
            return Ok(Default::default());
        }
        // Git ignores the aliases that have the name of one of its commands.
        let output = git.read("--list-cmds=builtins,main,others").run().await?;
        let commands = output.text().lines().map(str::to_owned).collect();
        Ok((aliases, commands))
    }

    /// What the command can lose, and the command of git that runs, following the aliases.
    fn effective(
        &self,
        aliases: &Aliases,
        commands: &HashSet<String>,
        depth: usize,
    ) -> (Risk, String) {
        let name = &self.subcommand;
        let itself = (self.risk(), name.clone());
        // `alias.name`, whatever its case, or `alias.name.command` in recent versions.
        let subsection = format!("alias.{name}.command");
        let plain = format!("alias.{name}");
        let last = |matches: &dyn Fn(&str) -> bool| {
            let mut aliases = aliases.iter().rev();
            aliases
                .find(|(key, _)| matches(key))
                .map(|(_, value)| value)
        };
        let definitions = [
            last(&|key| key.eq_ignore_ascii_case(&plain)),
            last(&|key| key == subsection),
        ];
        let is_command = commands.contains(name);
        let is_alias = definitions.iter().any(Option::is_some);
        if !is_alias || (is_command && !DEPRECATED.contains(&name.as_str())) {
            return itself;
        }
        let expanded = definitions.into_iter().flatten().map(|value| {
            let unknown = (Risk::Unprotected, name.clone());
            // Any program, or an alias of itself.
            if value.starts_with('!') || depth == 10 {
                return unknown;
            }
            let Some(mut words) = split_alias(value) else {
                return unknown;
            };
            words.extend(self.args.iter().cloned());
            let Ok(mut line) = Line::parse(words) else {
                return unknown;
            };
            line.config.splice(0..0, self.config.iter().cloned());
            line.effective(aliases, commands, depth + 1)
        });
        // Which of two definitions git follows does not matter: the worst counts.
        let other = is_command.then_some(itself.clone());
        let worst = expanded.chain(other).max_by_key(|(risk, _)| *risk);
        worst.unwrap_or(itself)
    }

    fn risk(&self) -> Risk {
        // Settings can name programs to run, but the user could as well run them.
        let command = self.subcommand.as_str();
        let first = self.args.first().map_or("", String::as_str);
        // Writes a file, anywhere.
        if self.has_long("output-directory") {
            return Risk::Unprotected;
        }
        if READ_ONLY.contains(&command) {
            return Risk::Read;
        }
        if let Some((_, forms)) = READ_ONLY_FORMS.iter().find(|(name, _)| *name == command) {
            let is_form = |arg: &String| forms.contains(&arg.as_str());
            let is_read = match command {
                // `git branch -v -D main`
                "branch" | "replace" | "tag" if !self.args.is_empty() => {
                    self.args.iter().all(is_form)
                }
                // `git remote -v remove origin`
                "remote" => {
                    let is_verbose = |arg: &&String| matches!(arg.as_str(), "-v" | "--verbose");
                    let verb = self.args.iter().find(|arg| !is_verbose(arg));
                    verb.is_none_or(is_form)
                }
                _ => forms.contains(&first),
            };
            if is_read {
                return Risk::Read;
            }
        }
        // Sub-commands are looked for anywhere: options can come before them.
        let has = |names: &[&str]| self.options().any(|arg| names.contains(&arg));
        let lose = |is_lost: bool| match is_lost {
            true => Risk::Unprotected,
            false => Risk::Protected,
        };
        match command {
            "worktree" if matches!(first, "add" | "lock" | "unlock" | "repair") => Risk::Protected,
            _ if UNPROTECTED.contains(&command) => Risk::Unprotected,
            "reflog" => lose(has(&["expire", "delete", "drop"])),
            // Ignored files, and other repositories.
            "clean" => lose(self.has_letter(&['x', 'X']) || self.count_force() > 1),
            "submodule" => lose(has(&["deinit", "update", "foreach"])),
            // Their settings are not recorded.
            "config" | "remote" => Risk::Unprotected,
            "checkout" | "switch" | "merge" | "pull" => lose(self.has_long("recurse-submodules")),
            // Ignored files of the directories that leave.
            "sparse-checkout" => lose(has(&["add", "clean", "init", "reapply", "set"])),
            // Recorded resolutions are not in restore points.
            "rerere" => lose(has(&["clear", "forget", "gc"])),
            // Nor are the files of LFS, nor what a server holds.
            "lfs" => lose(
                has(&["prune", "uninstall"])
                    || has(&["fetch", "pull"]) && (has(&["-p"]) || self.has_long("prune"))
                    || has(&["unlock"]) && (has(&["-f"]) || self.has_long("force")),
            ),
            // The resolution in progress. The notes themselves are recorded.
            "notes" => lose(self.has_long("abort")),
            // Only HEAD and the refs that it can point to are sure to be recorded.
            "symbolic-ref" => lose(
                self.has_letter(&['d'])
                    || self.has_long("delete")
                    || self.writes_another_symbolic_ref(),
            ),
            "refs" => lose(has(&["delete", "migrate", "rename", "update"])),
            "svn" => lose(has(&[
                "branch",
                "commit-diff",
                "dcommit",
                "set-tree",
                "tag",
            ])),
            "p4" => lose(has(&["submit"])),
            // These write the files that they are given.
            "archive" | "index-pack" => lose(self.has_letter(&['o'])),
            "bundle" => lose(has(&["create"])),
            "format-patch" => lose(self.has_letter(&['o'])),
            "merge-file" => lose(!has(&["-p", "--stdout"])),
            "checkout-index" => lose(self.has_long("prefix")),
            "fast-export" => lose(self.has_long("export-marks")),
            "apply" => lose(self.has_long("unsafe-paths")),
            _ => Risk::Protected,
        }
    }

    /// The arguments before `--`, after which there are no options.
    fn options(&self) -> impl Iterator<Item = &str> {
        let args = self.args.iter().map(String::as_str);
        args.take_while(|arg| *arg != "--")
    }

    /// Whether there is this long option, with or without a value. Git accepts abbreviations.
    fn has_long(&self, name: &str) -> bool {
        self.options().any(|arg| {
            arg.strip_prefix("--").is_some_and(|arg| {
                let arg = arg.split_once('=').map_or(arg, |(arg, _)| arg);
                !arg.is_empty() && name.starts_with(arg)
            })
        })
    }

    /// Whether one of these short options is there, alone or among others.
    fn has_letter(&self, letters: &[char]) -> bool {
        self.options().any(|arg| {
            arg.strip_prefix('-')
                .is_some_and(|arg| !arg.starts_with('-') && arg.contains(letters))
        })
    }

    /// `git symbolic-ref <name> <ref>`, for another name than HEAD.
    fn writes_another_symbolic_ref(&self) -> bool {
        let mut args = self.args.iter();
        let mut names = Vec::new();
        while let Some(arg) = args.next() {
            match arg.as_str() {
                // The reason of the change.
                "-m" => drop(args.next()),
                option if option.starts_with('-') => {}
                name => names.push(name),
            }
        }
        names.len() > 1 && names[0] != "HEAD"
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
        let count = |arg: &str| match arg.strip_prefix("--") {
            Some(long) => usize::from(!long.is_empty() && "force".starts_with(long)),
            None if arg.starts_with('-') => arg.matches('f').count(),
            None => 0,
        };
        self.options().map(count).sum()
    }
}

/// The words of an alias, split as git does. `None` if a quote is not closed.
fn split_alias(value: &str) -> Option<Vec<String>> {
    let mut words = Vec::new();
    let mut word: Option<String> = None;
    let mut quote = None;
    let mut chars = value.chars();
    while let Some(c) = chars.next() {
        match c {
            _ if quote == Some(c) => quote = None,
            '\'' | '"' if quote.is_none() => {
                quote = Some(c);
                word.get_or_insert_default();
            }
            '\\' if quote != Some('\'') => word.get_or_insert_default().push(chars.next()?),
            _ if quote.is_none() && c.is_ascii_whitespace() => words.extend(word.take()),
            _ => word.get_or_insert_default().push(c),
        }
    }
    words.extend(word);
    quote.is_none().then_some(words)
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
            "remote --verbose show origin",
            "replace -l",
            "log --grep=x -- --output",
            "diff --output-indicator-new=+",
            "ls-files -o",
            "grep -o x",
            "bundle verify a.bundle",
            "reflog show",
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
            "reflog -n 5",
            "notes remove HEAD",
            "notes prune",
            "notes add -f -m x",
            "symbolic-ref HEAD refs/heads/a",
            "symbolic-ref -m why HEAD refs/heads/a",
            "symbolic-ref HEAD",
            "archive HEAD",
            "format-patch -1",
            "merge-file -p a b c",
            "rerere",
            "sparse-checkout list",
            "lfs pull",
            "checkout other",
            "checkout --overwrite-ignore other",
            "clean -f -- -x",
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
            "remote -v remove origin",
            "submodule --quiet deinit -f .",
            "submodule -q update",
            "clean -f --forc",
            "diff --output a.txt",
            "log --outp=a.txt",
            "archive -o a.tar HEAD",
            "archive -oa.tar HEAD",
            "archive --output=a.tar HEAD",
            "bundle create a.bundle --all",
            "format-patch -o dir -1",
            "format-patch --output-directory dir -1",
            "lfs prune",
            "lfs fetch --prune",
            "lfs unlock --force a",
            "rerere clear",
            "rerere forget a",
            "notes merge --abort",
            "symbolic-ref -d refs/x/a",
            "symbolic-ref --del refs/x/a",
            "symbolic-ref refs/x/a refs/heads/a",
            "update-ref --stdin",
            "replace -d a",
            "reflog delete a@{0}",
            "config --unset a.b",
            "config --remove-section a",
            "worktree prune",
            "push origin :a",
            "push origin +a",
            "push --delete origin a",
            "push --mirror",
            "filter-branch --all",
            "sparse-checkout set a",
            "checkout --recurse-submodules a",
            "merge-file a b c",
            "checkout-index -a -f --prefix=/tmp/x/",
            "fast-export --export-marks=a --all",
            "mailinfo a b",
            "for-each-repo --config=a.b clean -fdx",
        ] {
            assert_eq!(risk(line), Risk::Unprotected, "{line}");
        }
    }

    #[test]
    fn aliases() {
        let aliases: Aliases = [
            ("alias.st", "status"),
            ("alias.wipe", "clean -d -x"),
            ("alias.again", "wipe"),
            ("alias.quoted", r#"diff "--output=/a b""#),
            ("alias.push", "status"),
            ("alias.clean", "log"),
            ("alias.loop", "loop"),
            ("alias.open", "log '"),
            ("alias.shell", "!ls"),
            ("alias.Sub.command", "clean -x"),
            ("alias.send", "push"),
            ("alias.whatchanged", "gc"),
        ]
        .map(|(key, value)| (key.to_owned(), value.to_owned()))
        .into();
        let commands: HashSet<String> = ["clean", "push", "status", "whatchanged"]
            .map(str::to_owned)
            .into();
        let effective = |line: &str| {
            let args = line.split(' ').map(str::to_owned).collect();
            let line = Line::parse(args).unwrap();
            line.effective(&aliases, &commands, 0)
        };
        for line in ["st", "ST -s"] {
            assert_eq!(effective(line).0, Risk::Read, "{line}");
        }
        // An alias never lowers the risk of a command.
        for line in [
            "push --force",
            "clean -x",
            "wipe -f",
            "again",
            "quoted",
            "loop",
            "open",
            "shell",
            "Sub",
            "whatchanged",
        ] {
            assert_eq!(effective(line).0, Risk::Unprotected, "{line}");
        }
        assert_eq!(effective("send").1, "push");
    }

    #[test]
    fn aliases_are_split_as_git_does() {
        let words = split_alias(r#"a  "b c" 'd\e' f\ g "" h"i"'j'"#).unwrap();
        assert_eq!(words, ["a", "b c", r"d\e", "f g", "", "hij"]);
        assert_eq!(split_alias("a \"b"), None);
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
