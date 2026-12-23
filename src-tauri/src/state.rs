//! Everything the commands work with. Does not depend on Tauri, so tests use it as it is.

use std::{
    collections::HashMap,
    ffi::OsString,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, Weak},
    time::{Duration, Instant, UNIX_EPOCH},
};

use git_core::{
    Git, GitError, GitErrorKind,
    log::{LogCursor, LogQuery},
    refs,
    runner::{CommandMode, CommandRecord, GitBinary},
    sync::{self, FetchOptions, FetchedRef},
    undo::{self, SnapshotRequest},
    unopened::{Unopened, is_occupied},
};

use tokio_util::sync::CancellationToken;

use crate::{
    command_log::{CommandLog, LoggedCommand},
    error::{AppError, AppResult},
    events::{AppEvent, EventSink},
    forge::Forges,
    ids::{OpId, RepoId, random_hex},
    operations::{OpContext, OpRequest, Operations, Target},
    prompt::{
        Audience, EditorPlan, Limits, Prompts,
        binding::{self, Endpoint, Expected, Reach},
    },
    registry::{Location, RegistryState, RepoKind, untrusted},
    secrets::{SecretStore, Vault},
    settings::SettingsState,
    store::Store,
    watcher::{Layout, RepoChanged, Scope, WatchOptions, Watcher},
};

/// How often to look for repositories to fetch.
const FETCH_TICK: Duration = Duration::from_secs(20);

/// What the host provides.
pub struct Environment {
    pub config_dir: PathBuf,
    /// This program, which git starts to ask questions.
    pub program: PathBuf,
    pub sink: Arc<dyn EventSink>,
    pub secrets: Arc<dyn SecretStore>,
    pub limits: Limits,
    pub watch: WatchOptions,
    /// More variables for git. Tests isolate it from the configuration of the user this way.
    pub git_env: Vec<(OsString, OsString)>,
}

/// An open repository.
struct Place {
    /// Bound to it, without the context of an operation.
    git: Git,
    layout: Layout,
}

/// Where the next page of a history starts.
struct SavedCursor {
    token: String,
    repo_id: RepoId,
    query: LogQuery,
    cursor: LogCursor,
}

pub struct AppState {
    pub registry: Arc<RegistryState>,
    pub settings: SettingsState,
    pub operations: Operations,
    pub watcher: Watcher,
    pub commands: Arc<CommandLog>,
    pub vault: Arc<Vault>,
    pub prompts: Prompts,
    pub forges: Forges,
    pub sink: Arc<dyn EventSink>,
    /// The program, or why it cannot be used.
    git: Mutex<Result<Arc<GitBinary>, GitError>>,
    pub(crate) git_env: Vec<(OsString, OsString)>,
    places: Mutex<HashMap<RepoId, Arc<Place>>>,
    cursors: Mutex<Vec<SavedCursor>>,
    /// What went wrong before the UI could listen to events.
    pub startup_problems: Vec<AppError>,
}

impl AppState {
    pub async fn start(environment: Environment) -> AppResult<Arc<Self>> {
        let Environment {
            config_dir,
            program,
            sink,
            secrets,
            limits,
            watch,
            git_env,
        } = environment;
        let (registry, registry_problem) =
            RegistryState::load(Store::new(&config_dir, "repositories.json"));
        let (settings, settings_problem) =
            SettingsState::load(Store::new(&config_dir, "settings.json"));
        let (vault, vault_problem) =
            Vault::load(secrets, Store::new(&config_dir, "credentials.json"));
        let vault = Arc::new(vault);
        let git_path = settings.get().tools.git_path;
        let git = GitBinary::discover(git_path.as_deref().map(Path::new)).await;
        let state = Arc::new(Self {
            registry: Arc::new(registry),
            settings,
            operations: Operations::new(sink.clone()),
            watcher: Watcher::new(sink.clone(), watch),
            commands: Arc::default(),
            prompts: Prompts::start(sink.clone(), vault.clone(), program, limits)?,
            forges: Forges::default(),
            vault,
            git: Mutex::new(git),
            git_env,
            places: Mutex::default(),
            cursors: Mutex::default(),
            startup_problems: [registry_problem, settings_problem, vault_problem]
                .into_iter()
                .flatten()
                .collect(),
            sink,
        });
        tokio::spawn(refresh_sidebar(Arc::downgrade(&state)));
        tokio::spawn(fetch_regularly(Arc::downgrade(&state)));
        let watching = state.clone();
        tokio::spawn(async move {
            // The active one first.
            let registry = watching.registry.view();
            for repo_id in registry.active_tab.iter().chain(&registry.open_tabs) {
                watching.watch(repo_id).await;
            }
        });
        Ok(state)
    }

    /// The git program, or why it cannot be used.
    pub fn git_binary(&self) -> Result<Arc<GitBinary>, GitError> {
        crate::lock(&self.git).clone()
    }

    /// Looks for git again, after it was installed or chosen in the settings.
    pub async fn detect_git(&self) {
        let path = self.settings.get().tools.git_path;
        let found = GitBinary::discover(path.as_deref().map(Path::new)).await;
        *crate::lock(&self.git) = found;
        crate::lock(&self.places).clear();
    }

    /// A handle without the context of an operation. All those of the app come from here: none
    /// can start git in a repository that the user does not trust, whatever directory it is moved to.
    fn plain_git(&self, directory: &Path) -> AppResult<Git> {
        let registry = self.registry.clone();
        let nowhere = std::env::temp_dir();
        let gate = move |directory: &Path| {
            // Operations without a repository run there.
            if directory == nowhere {
                return Ok(());
            }
            registry.allows(directory)
        };
        Ok(self.unguarded_git(directory)?.with_gate(Arc::new(gate)))
    }

    fn unguarded_git(&self, directory: &Path) -> AppResult<Git> {
        let git = Git::new(self.git_binary()?, directory);
        let variables = self.git_env.iter();
        Ok(variables.fold(git, |git, (key, value)| git.with_env(key, value)))
    }

    /// Whether git can be asked about the repository around this one.
    pub fn trusts_around(&self, found: &Unopened) -> bool {
        found
            .enclosing()
            .is_some_and(|around| self.registry.trusts(&around))
    }

    /// The only way to a repository of the list. Checks the trust each time, before anything else.
    async fn place(&self, repo_id: &RepoId) -> AppResult<Arc<Place>> {
        let found = self.registry.check(repo_id)?;
        let saved = self.registry.get(repo_id)?;
        let known = crate::lock(&self.places).get(repo_id).cloned();
        if let Some(place) = known
            && place.git.cwd() == saved.path
            && place.layout.git_dir.is_dir()
            && saved.path.is_dir()
        {
            return Ok(place);
        }
        let plain = self.plain_git(&saved.path)?;
        let repo = git_core::repo::open(&stay_in(&plain, &found)).await?;
        let location = Location::of(&repo, self.trusts_around(&found)).await?;
        if location.common_dir != found.common_dir {
            return Err(untrusted(&saved.path).into());
        }
        if location.path != saved.path {
            // The folder is still there but is not a repository any more, and a parent is one.
            return Err(GitError::new(
                GitErrorKind::NotARepository,
                format!("'{}' is not a repository any more", saved.path.display()),
            )
            .into());
        }
        let place = Arc::new(Place {
            git: plain.at(&location.path),
            layout: Layout {
                worktree: (!repo.info.is_bare).then(|| location.path.clone()),
                git_dir: location.git_dir,
                common_dir: location.common_dir,
            },
        });
        crate::lock(&self.places).insert(repo_id.clone(), place.clone());
        Ok(place)
    }

    /// The user trusts a repository of the list from now on.
    pub async fn trust(&self, repo_id: &RepoId) -> AppResult<()> {
        self.registry.trust(&self.registry.find(repo_id)?)?;
        // Until now only its files told what it is. If git refuses it, the UI finds out by itself.
        if let Ok(location) = self.locate(&self.registry.get(repo_id)?.path).await {
            let _ = self.registry.relocate(repo_id, location);
        }
        if self.registry.view().open_tabs.contains(repo_id) {
            self.watch(repo_id).await;
        }
        self.registry_changed();
        self.sink.emit(AppEvent::RepoChanged(RepoChanged {
            repo_id: repo_id.clone(),
            scopes: Scope::ALL.to_vec(),
        }));
        Ok(())
    }

    /// The user does not trust a folder any more. What runs in it is cancelled.
    pub fn distrust(&self, path: &str) -> AppResult<()> {
        let concerned = self.registry.distrust(path)?;
        for repo_id in &concerned {
            self.forget(repo_id);
        }
        for operation in self.operations.list() {
            if operation
                .repo_id
                .is_some_and(|repo_id| concerned.contains(&repo_id))
            {
                self.operations.cancel(&operation.op_id);
            }
        }
        self.registry_changed();
        Ok(())
    }

    /// Finds the repository that contains a path. Git is asked only if it is trusted.
    pub async fn locate(&self, path: &Path) -> AppResult<Location> {
        let found = Unopened::find(path)?;
        if !self.registry.trusts(&found) {
            return Ok(Location::from(&found));
        }
        let ask_around = self.trusts_around(&found);
        self.read_outside("repo_locate")
            .try_run(
                |git| async move { Location::find(&stay_in(&git, &found), path, ask_around).await },
            )
            .await
    }

    /// Prepares an operation that makes a repository in a folder, such as a clone. Call
    /// [`adopt`](Self::adopt) when it succeeded. A repository that was there before must be trusted
    /// already: otherwise, creating one over it would answer the question in place of the user.
    pub fn creating(&self, name: &'static str, directory: &Path) -> AppResult<Job<'_>> {
        let mut job = self.outside(name);
        if is_occupied(directory) {
            let is_trusted = Unopened::find(directory).is_ok_and(|found| {
                Self::is_root(&found, directory) && self.registry.trusts(&found)
            });
            if !is_trusted {
                return Err(untrusted(directory).into());
            }
        } else {
            job.is_new = true;
        }
        Ok(job)
    }

    /// Trusts the repository that the app has just made in this folder.
    pub fn adopt(&self, directory: &Path) -> AppResult<()> {
        let found = Unopened::find(directory)?;
        if Self::is_root(&found, directory) {
            self.registry.trust(&found)?;
        }
        Ok(())
    }

    fn is_root(found: &Unopened, directory: &Path) -> bool {
        dunce::canonicalize(directory).is_ok_and(|directory| directory == found.path)
    }

    /// The folder of a repository, to work on it in another program: a terminal or an editor can
    /// run git by itself.
    pub fn trusted_directory(&self, repo_id: &RepoId) -> AppResult<PathBuf> {
        let path = self.directory(repo_id)?;
        self.registry.check(repo_id)?;
        Ok(path)
    }

    /// The folder of a repository, to look at it.
    pub fn directory(&self, repo_id: &RepoId) -> AppResult<PathBuf> {
        let path = self.registry.get(repo_id)?.path;
        if !path.is_dir() {
            return Err(GitError::new(
                GitErrorKind::DirectoryNotFound,
                format!("'{}' does not exist any more", path.display()),
            )
            .into());
        }
        Ok(path)
    }

    /// Opens a repository in a tab, which becomes the active one.
    pub async fn open(&self, repo_id: &RepoId) -> AppResult<()> {
        self.registry.open_tab(repo_id)?;
        self.registry_changed();
        self.watch(repo_id).await;
        Ok(())
    }

    pub fn is_bare(&self, repo_id: &RepoId) -> AppResult<bool> {
        Ok(self.registry.get(repo_id)?.kind == RepoKind::Bare)
    }

    /// When something was last fetched, in milliseconds since the Unix epoch.
    pub fn last_fetch(&self, repo_id: &RepoId) -> AppResult<Option<u64>> {
        let file = self.registry.get(repo_id)?.git_dir.join("FETCH_HEAD");
        let time = file.metadata().and_then(|data| data.modified()).ok();
        let time = time.and_then(|time| time.duration_since(UNIX_EPOCH).ok());
        Ok(time.and_then(|time| u64::try_from(time.as_millis()).ok()))
    }

    /// Starts to watch a repository. It can be missing: the UI finds out by itself.
    pub async fn watch(&self, repo_id: &RepoId) {
        if self.watcher.is_open(repo_id) {
            return;
        }
        if let Ok(place) = self.place(repo_id).await {
            self.watcher
                .open(repo_id.clone(), place.layout.clone(), place.git.clone());
        }
    }

    /// Forgets what is known about a repository that was removed or moved.
    pub fn forget(&self, repo_id: &RepoId) {
        self.watcher.close(repo_id);
        crate::lock(&self.places).remove(repo_id);
    }

    pub fn registry_changed(&self) {
        let registry = self.registry.view();
        self.sink.emit(AppEvent::RegistryChanged(registry));
    }

    /// Prepares an operation that changes nothing. Several run at the same time.
    pub fn read<'a>(&'a self, repo_id: &'a RepoId, name: &'static str) -> Job<'a> {
        Job::new(self, Some(repo_id), name, CommandMode::Read)
    }

    /// Prepares an operation that changes a repository. Only one runs at a time.
    pub fn write<'a>(&'a self, repo_id: &'a RepoId, name: &'static str) -> Job<'a> {
        Job::new(self, Some(repo_id), name, CommandMode::Write)
    }

    /// Prepares an operation without a repository, such as a clone. Its handle is bound to the
    /// temporary directory.
    pub fn outside(&self, name: &'static str) -> Job<'_> {
        Job::new(self, None, name, CommandMode::Write)
    }

    /// The same, for what changes nothing.
    pub fn read_outside(&self, name: &'static str) -> Job<'_> {
        Job::new(self, None, name, CommandMode::Read)
    }

    /// Fetches all the remotes, without disturbing the user: no question, no error message. The
    /// command log tells what happened.
    pub async fn fetch_in_background(&self, repo_id: &RepoId, prune: bool) {
        let options = FetchOptions {
            prune: prune.then_some(true),
            ..FetchOptions::default()
        };
        // Runs with the reads, although it changes refs: git allows it, and the network can be too
        // slow to make a commit wait.
        let job = self.read(repo_id, "fetch_in_background");
        let _ = job
            .op(Some(OpId::new()))
            .in_background()
            .reaching(Reach::Repository)
            .undoable(before_fetch())
            .run_undoable_if(
                |fetched: &Vec<_>| loses_refs(fetched),
                |git| async move {
                    if refs::remotes(&git).await?.is_empty() {
                        return Ok(Vec::new());
                    }
                    Ok(sync::fetch(&git, &options).await?)
                },
            )
            .await;
    }

    /// Stops all operations and watchers. Nothing can start afterwards.
    pub async fn shut_down(&self) {
        self.operations.shut_down().await;
        self.prompts.stop().await;
        for repo in self.registry.view().repositories {
            self.watcher.close(&repo.id);
        }
    }

    /// Keeps the position in a history, and returns a name for it.
    pub fn save_cursor(&self, repo_id: &RepoId, query: LogQuery, cursor: LogCursor) -> String {
        const CAPACITY: usize = 256;
        let token = random_hex(8);
        let mut cursors = crate::lock(&self.cursors);
        if cursors.len() == CAPACITY {
            cursors.remove(0);
        }
        cursors.push(SavedCursor {
            token: token.clone(),
            repo_id: repo_id.clone(),
            query,
            cursor,
        });
        token
    }

    pub fn cursor(&self, repo_id: &RepoId, token: &str) -> AppResult<(LogQuery, LogCursor)> {
        let cursors = crate::lock(&self.cursors);
        let found = cursors
            .iter()
            .find(|saved| saved.token == token && saved.repo_id == *repo_id)
            .map(|saved| (saved.query.clone(), saved.cursor.clone()));
        found.ok_or_else(|| {
            GitError::new(
                GitErrorKind::StaleDiff,
                "this history is too old: read it again from the start",
            )
            .into()
        })
    }
}

/// Keeps git from looking for another repository in the parent folders, if it disagrees about the
/// one that was found.
fn stay_in(git: &Git, found: &Unopened) -> Git {
    match found.path.parent() {
        Some(parent) => git.with_env("GIT_CEILING_DIRECTORIES", parent),
        None => git.clone(),
    }
}

/// What a fetch can lose.
pub fn before_fetch() -> SnapshotRequest {
    SnapshotRequest::refs("fetch", ["refs/remotes/", "refs/heads/", "refs/tags/"])
}

/// Whether a fetch deserves its restore point. Otherwise, each fetch would hide the operation that
/// the user may want to undo.
pub fn loses_refs(fetched: &[FetchedRef]) -> bool {
    fetched.iter().any(|fetched| {
        let is_tracking = fetched.name.starts_with("refs/remotes/");
        fetched.old_oid.is_some() && (fetched.new_oid.is_none() || !is_tracking)
    })
}

/// Reports that the repositories that are not open may have changed, from time to time.
async fn refresh_sidebar(state: Weak<AppState>) {
    let mut waited = Duration::ZERO;
    const STEP: Duration = Duration::from_secs(5);
    loop {
        tokio::time::sleep(STEP).await;
        waited += STEP;
        let Some(state) = state.upgrade() else { return };
        let interval = state.settings.get().fetch.refresh_seconds;
        if waited < Duration::from_secs(interval.into()) {
            continue;
        }
        waited = Duration::ZERO;
        for repo in state.registry.view().repositories {
            if !repo.missing && !state.watcher.is_open(&repo.id) {
                state.sink.emit(AppEvent::RepoChanged(RepoChanged {
                    repo_id: repo.id,
                    scopes: vec![Scope::Status, Scope::Refs, Scope::Operation],
                }));
            }
        }
    }
}

/// Fetches the open repositories regularly, if the settings say so.
async fn fetch_regularly(state: Weak<AppState>) {
    let mut last: HashMap<RepoId, Instant> = HashMap::new();
    loop {
        tokio::time::sleep(FETCH_TICK).await;
        let Some(state) = state.upgrade() else { return };
        let settings = state.settings.get().fetch;
        if !settings.automatic {
            continue;
        }
        let interval = Duration::from_secs(u64::from(settings.interval_minutes) * 60);
        for repo_id in state.registry.view().open_tabs {
            // Also counts the failures: a server that is down is not asked again and again.
            let is_recent = |last: &Instant| last.elapsed() < interval;
            if last.get(&repo_id).is_some_and(is_recent) {
                continue;
            }
            last.insert(repo_id.clone(), Instant::now());
            state.fetch_in_background(&repo_id, settings.prune).await;
        }
    }
}

/// An operation being prepared by a command.
#[must_use = "nothing happens until `run`"]
pub struct Job<'a> {
    state: &'a AppState,
    repo_id: Option<&'a RepoId>,
    name: &'static str,
    mode: CommandMode,
    op_id: Option<OpId>,
    editor: Option<EditorPlan>,
    undoable: Option<SnapshotRequest>,
    /// Restore points in other worktrees, or in submodules.
    elsewhere: Vec<(PathBuf, SnapshotRequest)>,
    audience: Audience,
    reaches: Vec<Reach>,
    /// The operation makes the repository it runs in: there is nothing to trust yet.
    is_new: bool,
}

impl<'a> Job<'a> {
    fn new(
        state: &'a AppState,
        repo_id: Option<&'a RepoId>,
        name: &'static str,
        mode: CommandMode,
    ) -> Self {
        Self {
            state,
            repo_id,
            name,
            mode,
            op_id: None,
            editor: None,
            undoable: None,
            elsewhere: Vec::new(),
            audience: Audience::User,
            reaches: Vec::new(),
            is_new: false,
        }
    }

    /// With the id given by the UI, the operation reports its progress and can be cancelled.
    /// Writes get an id anyway.
    pub fn op(mut self, op_id: Option<OpId>) -> Self {
        self.op_id = op_id;
        self
    }

    /// Lets git open its editor, and tells what to answer.
    pub fn editor(mut self, plan: EditorPlan) -> Self {
        self.editor = Some(plan);
        self
    }

    /// Takes a restore point first, and refuses to run if it cannot.
    pub fn undoable(mut self, request: SnapshotRequest) -> Self {
        self.undoable = Some(request);
        self
    }

    /// Also takes a restore point in other worktrees or submodules that the operation changes.
    /// Each one is undone from the repository it belongs to.
    pub fn undoable_in(mut self, places: Vec<(PathBuf, SnapshotRequest)>) -> Self {
        self.elsewhere = places;
        self
    }

    /// Never asks anything to the user, who did not start this operation.
    pub fn in_background(mut self) -> Self {
        self.audience = Audience::Nobody;
        self
    }

    /// Tells what the operation contacts. The stored secrets for it answer the questions of git.
    /// Without this the user is always asked, except for the missing objects of a partial clone and
    /// for the key that signs.
    pub fn reaching(mut self, reach: Reach) -> Self {
        self.reaches.push(reach);
        self
    }

    /// Runs the operation when its turn comes. The handle it receives carries the cancellation,
    /// the progress, the log, and the way to ask questions.
    pub async fn run<T, F>(self, operation: impl FnOnce(Git) -> F + Send) -> AppResult<T>
    where
        T: Send,
        F: Future<Output = git_core::Result<T>> + Send,
    {
        self.try_run(|git| {
            let operation = operation(git);
            async move { Ok(operation.await?) }
        })
        .await
    }

    /// Like [`run`](Self::run), for an operation that can also fail outside git.
    pub async fn try_run<T, F>(self, operation: impl FnOnce(Git) -> F + Send) -> AppResult<T>
    where
        T: Send,
        F: Future<Output = AppResult<T>> + Send,
    {
        self.run_undoable_if(|_| true, operation).await
    }

    /// Like [`try_run`](Self::try_run), but forgets the restore point if the result shows that
    /// nothing was lost. A failure always keeps it.
    pub async fn run_undoable_if<T, F>(
        self,
        is_needed: impl FnOnce(&T) -> bool + Send,
        operation: impl FnOnce(Git) -> F + Send,
    ) -> AppResult<T>
    where
        T: Send,
        F: Future<Output = AppResult<T>> + Send,
    {
        let Self {
            state,
            repo_id,
            name,
            mode,
            op_id,
            editor,
            undoable,
            elsewhere,
            audience,
            reaches,
            is_new,
        } = self;
        let (git, target) = match repo_id {
            Some(repo_id) => {
                let place = state.place(repo_id).await?;
                let target = Target {
                    repo_id: repo_id.clone(),
                    git_dir: place.layout.git_dir.clone(),
                    common_dir: place.layout.common_dir.clone(),
                };
                (place.git.clone(), Some(target))
            }
            None if is_new => (state.unguarded_git(&std::env::temp_dir())?, None),
            None => (state.plain_git(&std::env::temp_dir())?, None),
        };
        let op_id = match mode {
            CommandMode::Read => op_id,
            CommandMode::Write => Some(op_id.unwrap_or_default()),
        };
        let request = OpRequest {
            target,
            op_id: op_id.clone(),
            name,
            mode,
        };
        let result = state
            .operations
            .run(request, |context: OpContext| async move {
                let observer =
                    |is_internal| state.observer(repo_id.cloned(), op_id.clone(), is_internal);
                let inspecting = git
                    .with_cancel(context.cancel.clone())
                    .with_observer(observer(true));
                let session = state.prompts.session(
                    repo_id.cloned(),
                    op_id.clone(),
                    editor,
                    audience,
                    state.expected(&inspecting, &reaches).await,
                    repo_id.is_some().then_some(inspecting),
                );
                let git = git
                    .with_cancel(context.cancel.clone())
                    .with_observer(observer(false));
                let git = match context.progress_sink() {
                    Some(sink) => git.with_progress(sink),
                    None => git,
                };
                let variables = session.env().into_iter();
                let git = variables.fold(git, |git, (key, value)| git.with_env(key, value));
                let internal = git.with_observer(observer(true));
                let mut restore_points = Vec::new();
                let here = undoable.map(|request| (internal.clone(), request));
                let there = elsewhere
                    .into_iter()
                    .map(|(directory, request)| (internal.at(directory), request));
                for (place, request) in here.into_iter().chain(there) {
                    match undo::snapshot(&place, request).await {
                        Ok(id) => restore_points.push((place, id)),
                        Err(error) => {
                            // Nothing ran: the other ones record nothing.
                            for (place, id) in restore_points {
                                let _ = undo::discard(&place, &id).await;
                            }
                            return Err(error.into());
                        }
                    }
                }
                let result = operation(git.clone()).await;
                let is_useless = result.as_ref().is_ok_and(|value| !is_needed(value));
                for (place, id) in restore_points {
                    // Also after a failure or a cancellation, which can leave changes. If this
                    // fails, the restore point stays, marked as unfinished.
                    let place = place.with_cancel(CancellationToken::new());
                    let _ = match is_useless {
                        true => undo::discard(&place, &id).await,
                        false => undo::finish(&place, &id).await.map(|_| ()),
                    };
                }
                session.finish(result).await
            })
            .await;
        if mode == CommandMode::Write
            && let Some(repo_id) = repo_id
        {
            // Also after a failure, which can leave a conflict.
            state.watcher.changed(repo_id, &Scope::ALL);
        }
        result
    }
}

impl AppState {
    /// Finds the servers before the operation runs, so that it cannot change them.
    async fn expected(&self, git: &Git, reaches: &[Reach]) -> Expected {
        let mut endpoints = binding::resolve(git, reaches).await;
        // The questions of ssh name the server behind an alias.
        let mut real = Vec::new();
        for host in endpoints.iter().filter_map(Endpoint::ssh_host) {
            real.extend(self.ssh_host(host).await.map(|host| Endpoint::ssh(&host)));
        }
        endpoints.extend(real);
        Expected {
            endpoints,
            ..Expected::default()
        }
    }

    fn observer(
        &self,
        repo_id: Option<RepoId>,
        op_id: Option<OpId>,
        is_internal: bool,
    ) -> git_core::runner::Observer {
        let log = self.commands.clone();
        let sink = self.sink.clone();
        Arc::new(move |record: &CommandRecord| {
            let command = log.record(LoggedCommand {
                repo_id: repo_id.clone(),
                op_id: op_id.clone(),
                is_internal,
                record: record.clone(),
            });
            sink.emit(AppEvent::GitCommand(command));
        })
    }
}
