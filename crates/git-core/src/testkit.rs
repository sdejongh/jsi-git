//! Temporary repositories for tests, in this crate and in those that use it.
//!
//! A [`Sandbox`] is a temporary directory with its own home, so neither the user's nor the
//! system's git configuration is read or written. Names and dates are fixed: object ids are the
//! same on every run. Helpers run git directly, not through [`crate::runner`], so that a test
//! prepares and checks a repository independently of the code it tests.
//!
//! ```no_run
//! # async fn example() -> git_core::Result<()> {
//! use git_core::testkit::Sandbox;
//!
//! let sandbox = Sandbox::new();
//! let repo = sandbox.repo("work");
//! repo.commit_file("a.txt", "one\n", "first");
//! let git = repo.git().await; // the handle to give to the functions under test
//! # Ok(()) }
//! ```

use std::{
    ffi::OsStr,
    fmt::Write as _,
    fs,
    io::Write as _,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};

use tempfile::TempDir;
use tokio::sync::OnceCell;

use crate::runner::{Git, GitBinary};

/// Date of the first commit: 2024-01-01 00:00:00 UTC. Each following one is a minute later.
pub const FIRST_DATE: u64 = 1_704_067_200;
pub const USER_NAME: &str = "Test User";
pub const USER_EMAIL: &str = "test@example.com";

struct Inner {
    directory: TempDir,
    clock: AtomicU64,
}

/// A temporary directory for the repositories of one test. Deleted when the last clone and the
/// last [`TestRepo`] are dropped.
#[derive(Clone)]
pub struct Sandbox(Arc<Inner>);

impl Default for Sandbox {
    fn default() -> Self {
        Self::new()
    }
}

impl Sandbox {
    pub fn new() -> Self {
        let directory = tempfile::Builder::new()
            .prefix("jsi-git-test-")
            .tempdir()
            .expect("create a temporary directory");
        let sandbox = Self(Arc::new(Inner {
            directory,
            clock: AtomicU64::new(FIRST_DATE),
        }));
        fs::create_dir(sandbox.home()).expect("create the home directory");
        for (key, value) in [
            ("user.name", USER_NAME),
            ("user.email", USER_EMAIL),
            ("init.defaultBranch", "main"),
            ("core.autocrlf", "false"),
            ("gc.auto", "0"),
            ("maintenance.auto", "false"),
            ("protocol.file.allow", "always"),
        ] {
            sandbox.set_global_config(key, value);
        }
        sandbox
    }

    /// Real path of the sandbox: symbolic links are resolved, as in the paths git prints.
    pub fn path(&self) -> PathBuf {
        let path = self.0.directory.path();
        if cfg!(windows) {
            // `canonicalize` would return a `\\?\` path there.
            path.to_owned()
        } else {
            path.canonicalize().expect("resolve the sandbox path")
        }
    }

    pub fn home(&self) -> PathBuf {
        self.path().join("home")
    }

    /// Changes the configuration of the simulated user.
    pub fn set_global_config(&self, key: &str, value: &str) {
        self.run(&self.path(), &["config", "--global", key, value]);
    }

    /// Creates a repository with a worktree, on the unborn branch `main`.
    pub fn repo(&self, name: &str) -> TestRepo {
        self.init(name, &[])
    }

    /// Creates a bare repository, to serve as a remote.
    pub fn bare(&self, name: &str) -> TestRepo {
        self.init(name, &["--bare"])
    }

    /// Runs `git init` with more options.
    pub fn init(&self, name: &str, options: &[&str]) -> TestRepo {
        let path = self.path().join(name);
        fs::create_dir_all(&path).expect("create the repository directory");
        let args: Vec<&str> = ["init", "--quiet"]
            .into_iter()
            .chain(options.iter().copied())
            .collect();
        self.run(&path, &args);
        self.at(path)
    }

    /// Clones `origin` with the remote name `origin`.
    pub fn clone_of(&self, origin: &TestRepo, name: &str) -> TestRepo {
        let path = self.path().join(name);
        let args = [
            OsStr::new("clone"),
            "--quiet".as_ref(),
            origin.path().as_ref(),
            path.as_ref(),
        ];
        self.run(&self.path(), &args);
        self.at(path)
    }

    /// Helpers for an existing repository or worktree of the sandbox.
    pub fn at(&self, path: PathBuf) -> TestRepo {
        TestRepo {
            sandbox: self.clone(),
            path,
        }
    }

    /// A handle isolated like the helpers, in any directory.
    pub async fn git(&self, cwd: impl Into<PathBuf>) -> Git {
        static BINARY: OnceCell<Arc<GitBinary>> = OnceCell::const_new();
        let binary = BINARY
            .get_or_init(async || GitBinary::discover(None).await.expect("find git"))
            .await;
        self.env()
            .into_iter()
            .fold(Git::new(binary.clone(), cwd), |git, (key, value)| {
                git.with_env(key, value)
            })
    }

    /// The environment that isolates git.
    pub fn env(&self) -> Vec<(&'static str, String)> {
        let home = self.home();
        let text = |path: &Path| path.to_str().expect("UTF-8 sandbox path").to_owned();
        let date = format!("{} +0000", self.0.clock.load(Ordering::Relaxed));
        vec![
            ("HOME", text(&home)),
            ("USERPROFILE", text(&home)),
            ("XDG_CONFIG_HOME", text(&home.join(".config"))),
            ("GNUPGHOME", text(&home.join(".gnupg"))),
            ("GIT_CONFIG_GLOBAL", text(&home.join(".gitconfig"))),
            ("GIT_CONFIG_NOSYSTEM", "1".to_owned()),
            ("GIT_ATTR_NOSYSTEM", "1".to_owned()),
            ("GIT_CEILING_DIRECTORIES", text(&self.path())),
            ("GIT_AUTHOR_DATE", date.clone()),
            ("GIT_COMMITTER_DATE", date),
        ]
    }

    /// Makes the next commits a minute later than the previous ones.
    pub fn tick(&self) {
        self.0.clock.fetch_add(60, Ordering::Relaxed);
    }

    fn run<A: AsRef<OsStr>>(&self, cwd: &Path, args: &[A]) -> String {
        let result = self.try_run(cwd, args, &[]);
        assert!(
            result.code == 0,
            "git {:?} failed with code {}\n{}{}",
            args.iter().map(AsRef::as_ref).collect::<Vec<_>>(),
            result.code,
            result.stdout,
            result.stderr
        );
        result.stdout
    }

    #[allow(clippy::disallowed_methods)] // Independent from the runner on purpose.
    fn try_run<A: AsRef<OsStr>>(&self, cwd: &Path, args: &[A], stdin: &[u8]) -> TestOutput {
        let mut command = Command::new("git");
        for (key, _) in std::env::vars_os() {
            if key.to_string_lossy().starts_with("GIT_") {
                command.env_remove(key);
            }
        }
        let mut child = command
            .args(args)
            .current_dir(cwd)
            .envs(self.env())
            .env("LC_ALL", "C")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_EDITOR", ":")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("run git");
        let mut pipe = child.stdin.take().expect("stdin is piped");
        std::thread::scope(|scope| {
            scope.spawn(move || {
                let _ = pipe.write_all(stdin);
            });
            let output = child.wait_with_output().expect("wait for git");
            TestOutput {
                code: output.status.code().unwrap_or(-1),
                stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
                stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
            }
        })
    }
}

#[derive(Debug)]
pub struct TestOutput {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

/// A repository of a [`Sandbox`], with synchronous helpers that panic on failure.
#[derive(Clone)]
pub struct TestRepo {
    sandbox: Sandbox,
    path: PathBuf,
}

impl TestRepo {
    pub fn sandbox(&self) -> &Sandbox {
        &self.sandbox
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The handle to give to the functions under test.
    pub async fn git(&self) -> Git {
        self.sandbox.git(&self.path).await
    }

    /// Runs git and returns what it prints, unchanged.
    pub fn run<A: AsRef<OsStr>>(&self, args: &[A]) -> String {
        self.sandbox.run(&self.path, args)
    }

    /// Runs git when it may fail.
    pub fn try_run<A: AsRef<OsStr>>(&self, args: &[A]) -> TestOutput {
        self.sandbox.try_run(&self.path, args, &[])
    }

    pub fn run_with_stdin<A: AsRef<OsStr>>(&self, args: &[A], stdin: &[u8]) -> String {
        let result = self.sandbox.try_run(&self.path, args, stdin);
        assert!(result.code == 0, "git failed: {}", result.stderr);
        result.stdout
    }

    /// Writes a file of the worktree, creating its directories.
    pub fn write(&self, path: impl AsRef<Path>, content: impl AsRef<[u8]>) {
        let path = self.path.join(path);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("create directories");
        }
        fs::write(path, content).expect("write a file");
    }

    pub fn read(&self, path: impl AsRef<Path>) -> Vec<u8> {
        fs::read(self.path.join(path)).expect("read a file")
    }

    pub fn exists(&self, path: impl AsRef<Path>) -> bool {
        self.path.join(path).symlink_metadata().is_ok()
    }

    pub fn delete(&self, path: impl AsRef<Path>) {
        fs::remove_file(self.path.join(path)).expect("delete a file");
    }

    /// Installs a hook, given as the lines of a shell script. Git for Windows runs hooks with the
    /// shell it comes with.
    pub fn hook(&self, name: &str, script: &str) {
        let hooks = self
            .path
            .join(self.run(&["rev-parse", "--git-path", "hooks"]).trim());
        fs::create_dir_all(&hooks).expect("create the hooks directory");
        let file = hooks.join(name);
        fs::write(&file, format!("#!/bin/sh\n{script}\n")).expect("write a hook");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&file, fs::Permissions::from_mode(0o755))
                .expect("make a hook executable");
        }
    }

    /// The whole message of a commit.
    pub fn message(&self, revision: &str) -> String {
        self.run(&[
            "log",
            "--no-walk",
            "--encoding=UTF-8",
            "--format=%B",
            revision,
        ])
        .trim_end()
        .to_owned()
    }

    /// The subjects of the commits of a range, oldest first.
    pub fn subjects(&self, range: &str) -> Vec<String> {
        self.run(&["log", "--reverse", "--topo-order", "--format=%s", range])
            .lines()
            .map(str::to_owned)
            .collect()
    }

    pub fn stage_all(&self) {
        self.run(&["add", "--all"]);
    }

    /// Content of a file in the index.
    pub fn staged(&self, path: &str) -> String {
        self.run(&["cat-file", "blob", &format!(":{path}")])
    }

    /// Commits what is staged, even if nothing is, and returns the commit id.
    pub fn commit(&self, message: &str) -> String {
        self.sandbox.tick();
        self.run(&["commit", "--quiet", "--allow-empty", "-m", message]);
        self.rev("HEAD")
    }

    /// Stages everything and commits.
    pub fn commit_all(&self, message: &str) -> String {
        self.stage_all();
        self.commit(message)
    }

    /// Writes one file, stages everything and commits.
    pub fn commit_file(&self, path: &str, content: impl AsRef<[u8]>, message: &str) -> String {
        self.write(path, content);
        self.commit_all(message)
    }

    /// The object id of a revision.
    pub fn rev(&self, revision: &str) -> String {
        self.run(&["rev-parse", "--verify", revision])
            .trim()
            .to_owned()
    }

    /// Creates a branch at HEAD and switches to it.
    pub fn branch(&self, name: &str) {
        self.run(&["switch", "--quiet", "--create", name]);
    }

    pub fn switch(&self, name: &str) {
        self.run(&["switch", "--quiet", name]);
    }

    /// Merges with a merge commit, without conflict, and returns the commit id.
    pub fn merge(&self, branches: &[&str]) -> String {
        self.sandbox.tick();
        let mut args = vec!["merge", "--quiet", "--no-ff", "--no-edit"];
        args.extend(branches);
        self.run(&args);
        self.rev("HEAD")
    }

    /// Leaves the repository in the middle of a merge of `theirs` into `main`, with a content
    /// conflict in `file.txt`. Ours is `main side`, theirs is `other side`.
    pub fn conflicting_merge(&self) {
        self.diverge();
        let merge = self.try_run(&["merge", "theirs"]);
        assert_eq!(merge.code, 1, "expected a conflict: {merge:?}");
    }

    /// Creates `main` and `theirs`, whose last commits change the same line of `file.txt`, and
    /// stays on `main`.
    pub fn diverge(&self) {
        self.commit_file("file.txt", "first\nbase\nlast\n", "base");
        self.branch("theirs");
        self.commit_file("file.txt", "first\nother side\nlast\n", "their change");
        self.switch("main");
        self.commit_file("file.txt", "first\nmain side\nlast\n", "our change");
    }

    /// Creates a history of `count` commits on `main`, where a side branch of up to
    /// `branch_length` commits leaves and is merged regularly. Fast enough for 100k commits.
    /// Overwrites `main`, and leaves the worktree out of date.
    pub fn generate_history(&self, count: usize, branch_length: usize) {
        let mut stream = String::from("blob\nmark :1\ndata 2\nx\n\n");
        // Marks of commits start after the blob. `main` is at `tip`.
        let mut mark = 1;
        let mut commit = |stream: &mut String, parents: &[usize]| {
            mark += 1;
            let date = FIRST_DATE + 60 * mark as u64;
            let message = format!("commit {}", mark - 1);
            let _ = write!(
                stream,
                "commit refs/heads/main\nmark :{mark}\n\
                 author {USER_NAME} <{USER_EMAIL}> {date} +0000\n\
                 committer {USER_NAME} <{USER_EMAIL}> {date} +0000\n\
                 data {}\n{message}\n",
                message.len()
            );
            if let Some((first, others)) = parents.split_first() {
                let _ = writeln!(stream, "from :{first}");
                for other in others {
                    let _ = writeln!(stream, "merge :{other}");
                }
            }
            let _ = writeln!(stream, "M 100644 :1 file-{}\n", mark % 100);
            mark
        };

        let mut tip = commit(&mut stream, &[]);
        let mut made = 1;
        let mut round = 0;
        while made < count {
            round += 1;
            let length = (round % branch_length.max(1) + 1).min((count - made).saturating_sub(2));
            if length == 0 {
                tip = commit(&mut stream, &[tip]);
                made += 1;
                continue;
            }
            let mut side = tip;
            for _ in 0..length {
                side = commit(&mut stream, &[side]);
            }
            let main = commit(&mut stream, &[tip]);
            tip = commit(&mut stream, &[main, side]);
            made += length + 2;
        }
        let _ = writeln!(stream, "reset refs/heads/main\nfrom :{tip}\n");
        self.run_with_stdin(&["fast-import", "--quiet", "--force"], stream.as_bytes());
    }
}
