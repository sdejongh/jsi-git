//! Tells the UI when something changed in an open repository.
//!
//! The system reports each changed file, or polling replaces it when it cannot. On Linux every
//! directory needs a watch of its own, and their number is limited: those that git ignores, such as
//! `node_modules`, are left out. Elsewhere one watch covers a whole tree, and the ignored files are
//! filtered out afterwards.
//!
//! Reading a repository does not wake the watcher up: git is told not to refresh the index
//! (`GIT_OPTIONAL_LOCKS=0`), and only creations, modifications and deletions are reported.

mod poll;
mod scopes;

use std::{
    collections::{BTreeSet, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

use git_core::{Git, RepoPath};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher as _};
use serde::Serialize;
use tokio::{sync::mpsc, task::JoinHandle, time::Instant};
use ts_rs::TS;

use crate::{
    events::{AppEvent, EventSink},
    ids::RepoId,
};
use poll::Signatures;
use scopes::Change;
pub use scopes::{Layout, Scope};

/// Whether one watch covers all the directories under it at no cost.
const RECURSIVE: bool = cfg!(any(windows, target_os = "macos"));

/// Beyond this number of changed files, asking git which ones are ignored costs more than it saves.
const MAX_CHECKED: usize = 1000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RepoChanged {
    pub repo_id: RepoId,
    pub scopes: Vec<Scope>,
}

#[derive(Debug, Clone, Copy)]
pub struct WatchOptions {
    /// How long to wait for more changes before reporting.
    pub quiet: Duration,
    /// How long changes can be held back when they never stop.
    pub longest: Duration,
    /// Between two checks, when the system cannot report changes.
    pub poll: Duration,
    /// Beyond this number of directories, polling is used instead. The limit of the system is for
    /// all the programs of the user.
    pub max_directories: usize,
}

impl Default for WatchOptions {
    fn default() -> Self {
        Self {
            quiet: Duration::from_millis(150),
            longest: Duration::from_secs(1),
            poll: Duration::from_secs(3),
            max_directories: 30_000,
        }
    }
}

enum Message {
    Files(notify::Result<notify::Event>),
    Changed(Vec<Scope>),
}

struct Watched {
    sender: mpsc::UnboundedSender<Message>,
    task: JoinHandle<()>,
}

impl Drop for Watched {
    fn drop(&mut self) {
        self.task.abort();
    }
}

pub struct Watcher {
    sink: Arc<dyn EventSink>,
    options: WatchOptions,
    repos: Mutex<HashMap<RepoId, Watched>>,
}

impl Watcher {
    pub fn new(sink: Arc<dyn EventSink>, options: WatchOptions) -> Self {
        Self {
            sink,
            options,
            repos: Mutex::default(),
        }
    }

    /// Starts to watch a repository, or starts again if its place changed. `git` is bound to it.
    /// Must be called in a tokio runtime.
    pub fn open(&self, repo_id: RepoId, layout: Layout, git: Git) {
        let (sender, receiver) = mpsc::unbounded_channel();
        let task = Task {
            repo_id: repo_id.clone(),
            layout,
            git,
            sink: self.sink.clone(),
            options: self.options,
            sender: sender.clone(),
            native: None,
            directories: HashSet::new(),
            ignored: HashSet::new(),
            polls_files: false,
            polls_git: false,
        };
        let task = tokio::spawn(task.run(receiver));
        crate::lock(&self.repos).insert(repo_id, Watched { sender, task });
    }

    pub fn is_open(&self, repo_id: &RepoId) -> bool {
        crate::lock(&self.repos).contains_key(repo_id)
    }

    pub fn close(&self, repo_id: &RepoId) {
        crate::lock(&self.repos).remove(repo_id);
    }

    /// Reports a change that the app made itself, without waiting for the system to notice.
    pub fn changed(&self, repo_id: &RepoId, scopes: &[Scope]) {
        let message = Message::Changed(scopes.to_vec());
        let sent = match crate::lock(&self.repos).get(repo_id) {
            Some(watched) => watched.sender.send(message).is_ok(),
            None => false,
        };
        if !sent {
            self.sink.emit(AppEvent::RepoChanged(RepoChanged {
                repo_id: repo_id.clone(),
                scopes: scopes.to_vec(),
            }));
        }
    }
}

struct Task {
    repo_id: RepoId,
    layout: Layout,
    git: Git,
    sink: Arc<dyn EventSink>,
    options: WatchOptions,
    sender: mpsc::UnboundedSender<Message>,
    native: Option<RecommendedWatcher>,
    /// Those of the worktree that are watched, except where one watch covers all.
    directories: HashSet<PathBuf>,
    /// Ignored directories, relative to the worktree.
    ignored: HashSet<PathBuf>,
    polls_files: bool,
    polls_git: bool,
}

/// Changes to report.
#[derive(Default)]
struct Pending {
    scopes: BTreeSet<Scope>,
    files: BTreeSet<PathBuf>,
    /// Some changes were missed.
    must_rescan: bool,
    /// When they must be reported at the latest.
    limit: Option<Instant>,
}

impl Task {
    async fn run(mut self, mut receiver: mpsc::UnboundedReceiver<Message>) {
        self.start().await;
        let mut signatures = self.signatures().await;
        // The page may have read the repository before the watches were there to report what changed
        // since.
        self.emit(Scope::ALL);
        let mut poll_at = Instant::now() + self.options.poll;
        let mut pending = Pending::default();
        let mut report_at: Option<Instant> = None;
        loop {
            let polls = self.polls_files || self.polls_git;
            let far = Instant::now() + Duration::from_secs(3600);
            tokio::select! {
                message = receiver.recv() => {
                    let Some(message) = message else { return };
                    let mut quiet = self.options.quiet;
                    match message {
                        Message::Files(event) => self.sort(event, &mut pending),
                        Message::Changed(scopes) => {
                            pending.scopes.extend(scopes);
                            // The events of this change arrived already, or are about to.
                            quiet = quiet.min(Duration::from_millis(30));
                        }
                    }
                    if !pending.scopes.is_empty() || !pending.files.is_empty() || pending.must_rescan {
                        let now = Instant::now();
                        let limit = *pending.limit.get_or_insert(now + self.options.longest);
                        report_at = Some((now + quiet).min(limit));
                    }
                }
                () = tokio::time::sleep_until(report_at.unwrap_or(far)), if report_at.is_some() => {
                    report_at = None;
                    self.report(std::mem::take(&mut pending)).await;
                }
                () = tokio::time::sleep_until(poll_at), if polls => {
                    let start = Instant::now();
                    let now = self.signatures().await;
                    if let (Some(before), Some(now)) = (&signatures, &now) {
                        self.emit(now.differences(before));
                    }
                    signatures = now;
                    // Never spends more than a tenth of the time on this.
                    poll_at = Instant::now() + self.options.poll.max(start.elapsed() * 10);
                }
            }
        }
    }

    async fn signatures(&self) -> Option<Signatures> {
        if self.polls_files || self.polls_git {
            Some(Signatures::read(&self.git, &self.layout).await)
        } else {
            None
        }
    }

    fn emit(&self, scopes: impl IntoIterator<Item = Scope>) {
        let scopes: Vec<Scope> = scopes.into_iter().collect();
        if !scopes.is_empty() {
            self.sink.emit(AppEvent::RepoChanged(RepoChanged {
                repo_id: self.repo_id.clone(),
                scopes,
            }));
        }
    }

    async fn start(&mut self) {
        let sender = self.sender.clone();
        let handler = move |event| {
            let _ = sender.send(Message::Files(event));
        };
        match RecommendedWatcher::new(handler, notify::Config::default()) {
            Ok(watcher) => self.native = Some(watcher),
            Err(_) => {
                self.polls_files = true;
                self.polls_git = true;
                return;
            }
        }
        if self.watch_git().is_err() {
            self.polls_git = true;
        }
        self.watch_worktree().await;
    }

    fn watch(&mut self, path: &Path, mode: RecursiveMode) -> notify::Result<()> {
        let Some(native) = &mut self.native else {
            return Ok(());
        };
        match native.watch(path, mode) {
            // Deleted in the meantime.
            Err(error) if matches!(error.kind, notify::ErrorKind::PathNotFound) => Ok(()),
            Err(error) => match &error.kind {
                notify::ErrorKind::Io(io) if io.kind() == std::io::ErrorKind::NotFound => Ok(()),
                _ => Err(error),
            },
            Ok(()) => Ok(()),
        }
    }

    /// Watches the git directories, without the objects.
    fn watch_git(&mut self) -> notify::Result<()> {
        let Layout {
            worktree,
            git_dir,
            common_dir,
        } = self.layout.clone();
        if RECURSIVE {
            let covered = |path: &Path| {
                worktree
                    .as_ref()
                    .is_some_and(|worktree| path.starts_with(worktree))
            };
            if !covered(&common_dir) {
                self.watch(&common_dir, RecursiveMode::Recursive)?;
            }
            if !covered(&git_dir) && !git_dir.starts_with(&common_dir) {
                self.watch(&git_dir, RecursiveMode::Recursive)?;
            }
            return Ok(());
        }
        // Again until there is nothing new: a directory created before the one that contains it was
        // watched is not reported.
        let mut watched = HashSet::new();
        loop {
            let mut found = git_directories(&git_dir, &common_dir);
            found.retain(|directory| directory.is_dir() && !watched.contains(directory));
            if found.is_empty() {
                return Ok(());
            }
            for directory in found {
                self.watch(&directory, RecursiveMode::NonRecursive)?;
                watched.insert(directory);
            }
        }
    }

    /// Watches the worktree, or decides to poll it.
    async fn watch_worktree(&mut self) {
        let Some(worktree) = self.layout.worktree.clone() else {
            return;
        };
        self.ignored = self.read_ignored().await;
        let watched = if RECURSIVE {
            self.watch(&worktree, RecursiveMode::Recursive).is_ok()
        } else {
            self.watch_directories(worktree).await
        };
        if !watched {
            self.polls_files = true;
            // Other programs need watches too.
            for directory in std::mem::take(&mut self.directories) {
                if let Some(native) = &mut self.native {
                    let _ = native.unwatch(&directory);
                }
            }
        }
    }

    /// Watches a directory of the worktree and those it contains. Returns `false` if there are too
    /// many of them.
    async fn watch_directories(&mut self, directory: PathBuf) -> bool {
        let Some(worktree) = self.layout.worktree.clone() else {
            return true;
        };
        let limit = self.options.max_directories;
        // Again until there is nothing new: a directory created before the one that contains it was
        // watched is not reported, and what happens in it would never be.
        loop {
            let (start, worktree) = (directory.clone(), worktree.clone());
            let ignored = self.ignored.clone();
            let mut found = tokio::task::spawn_blocking(move || {
                let mut found = Vec::new();
                let skip = |path: &Path| {
                    path.file_name().is_some_and(|name| name == ".git")
                        || path
                            .strip_prefix(&worktree)
                            .is_ok_and(|inside| ignored.contains(inside))
                };
                find_directories(&start, &skip, limit, &mut found);
                found
            })
            .await
            .unwrap_or_default();
            found.retain(|directory| !self.directories.contains(directory));
            if found.is_empty() {
                return true;
            }
            if self.directories.len() + found.len() > limit {
                return false;
            }
            for directory in found {
                if self.watch(&directory, RecursiveMode::NonRecursive).is_err() {
                    return false;
                }
                self.directories.insert(directory);
            }
        }
    }

    async fn read_ignored(&self) -> HashSet<PathBuf> {
        let output = self
            .git
            .read("ls-files")
            .args(["--others", "--ignored", "--exclude-standard"])
            .args(["--directory", "-z"])
            .run()
            .await;
        let Ok(output) = output else {
            return HashSet::new();
        };
        output
            .nul_fields()
            .filter_map(|path| path.strip_suffix(b"/"))
            .filter_map(|path| RepoPath::from_git(path).to_os_string().ok())
            .map(PathBuf::from)
            .collect()
    }

    fn sort(&self, event: notify::Result<notify::Event>, pending: &mut Pending) {
        let event = match event {
            Ok(event) => event,
            Err(_) => {
                pending.must_rescan = true;
                return;
            }
        };
        if event.need_rescan() {
            pending.must_rescan = true;
            return;
        }
        if matches!(event.kind, EventKind::Access(_)) {
            return;
        }
        for path in &event.paths {
            match self.layout.classify(path) {
                Change::None => {}
                Change::Scopes(scopes) => {
                    pending.scopes.extend(scopes);
                    // New directories of refs need a watch.
                    pending.must_rescan |= !RECURSIVE
                        && matches!(event.kind, EventKind::Create(_))
                        && path.is_dir()
                        && path.starts_with(self.layout.common_dir.join("refs"));
                }
                Change::Worktree(inside) => {
                    let mut parents = inside.ancestors().filter(|path| path.parent().is_some());
                    if !self.polls_files && !parents.any(|path| self.ignored.contains(path)) {
                        pending.files.insert(inside);
                    }
                }
            }
        }
    }

    async fn report(&mut self, pending: Pending) {
        let Pending {
            mut scopes,
            files,
            must_rescan,
            ..
        } = pending;
        let mut rescan_files = scopes.contains(&Scope::Config);
        if must_rescan {
            // Also when the refs only have a new directory: cheap enough.
            if self.watch_git().is_err() {
                self.polls_git = true;
            }
            if scopes.is_empty() {
                scopes.extend(Scope::ALL);
                rescan_files = true;
            }
        }
        if !files.is_empty() {
            rescan_files |= files.iter().any(|path| path.ends_with(".gitignore"));
            if self.sort_files(&files).await {
                scopes.insert(Scope::Status);
            }
        }
        if rescan_files && !self.polls_files {
            self.watch_worktree().await;
        }
        self.emit(scopes);
    }

    /// Watches the new directories. Returns whether some of the files are not ignored.
    async fn sort_files(&mut self, files: &BTreeSet<PathBuf>) -> bool {
        let Some(worktree) = self.layout.worktree.clone() else {
            return false;
        };
        let ignored = if files.len() > MAX_CHECKED {
            Some(HashSet::new())
        } else {
            self.find_ignored(files).await
        };
        let mut has_visible = false;
        for file in files {
            // If git cannot tell, as for files of submodules, better one refresh too many.
            let is_ignored = ignored
                .as_ref()
                .is_some_and(|ignored| ignored.contains(file));
            has_visible |= !is_ignored;
            let path = worktree.join(file);
            // A directory that was deleted lost its watch, even if there is a new one there.
            self.directories.retain(|known| !known.starts_with(&path));
            if !path.symlink_metadata().is_ok_and(|data| data.is_dir()) {
                continue;
            }
            if is_ignored {
                self.ignored.insert(file.clone());
            } else if !RECURSIVE && !self.watch_directories(path).await {
                self.polls_files = true;
            }
        }
        has_visible
    }

    async fn find_ignored(&self, files: &BTreeSet<PathBuf>) -> Option<HashSet<PathBuf>> {
        let mut input = Vec::new();
        for file in files {
            input.extend_from_slice(file.as_os_str().as_encoded_bytes());
            input.push(0);
        }
        let output = self
            .git
            .read("check-ignore")
            .args(["-z", "--stdin"])
            .stdin(input)
            .ok_codes(&[0, 1])
            .run()
            .await
            .ok()?;
        let paths = output
            .nul_fields()
            .filter_map(|path| RepoPath::from_git(path).to_os_string().ok());
        Some(paths.map(PathBuf::from).collect())
    }
}

/// The directories to watch in the git directories, which may not exist.
fn git_directories(git_dir: &Path, common_dir: &Path) -> Vec<PathBuf> {
    let mut directories = vec![git_dir.to_owned(), common_dir.to_owned()];
    for name in ["info", "logs/refs", "reftable", "worktrees"] {
        directories.push(common_dir.join(name));
    }
    directories.push(git_dir.join("info"));
    directories.push(git_dir.join("reftable"));
    let others = fs::read_dir(common_dir.join("worktrees"));
    directories.extend(
        others
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.path()),
    );
    find_directories(
        &common_dir.join("refs"),
        &|_| false,
        usize::MAX,
        &mut directories,
    );
    directories
}

/// Adds a directory and those it contains, unless they are skipped. Stops a little after `limit`.
fn find_directories(
    directory: &Path,
    skip: &dyn Fn(&Path) -> bool,
    limit: usize,
    found: &mut Vec<PathBuf>,
) {
    if found.len() > limit || skip(directory) {
        return;
    }
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    found.push(directory.to_owned());
    for entry in entries.flatten() {
        // Does not follow symbolic links.
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            find_directories(&entry.path(), skip, limit, found);
        }
    }
}
