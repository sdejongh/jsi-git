//! The backend without its window, on repositories of a sandbox.

#![allow(dead_code)] // Each test file uses a part of it.

use std::{
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

pub mod page;

use git_core::{
    testkit::{Sandbox, TestRepo},
    unopened::Unopened,
};
use jsi_git_app::{
    error::AppResult,
    events::AppEvent,
    ids::RepoId,
    prompt::Limits,
    registry::Location,
    secrets::{MemoryStore, Secret, SecretStore},
    state::{AppState, Environment},
    watcher::{RepoChanged, WatchOptions},
};
use tokio::sync::mpsc;

/// Long enough for a busy CI machine.
pub const PATIENCE: Duration = Duration::from_secs(20);

/// Counts how many times a secret is read.
#[derive(Default)]
pub struct Keyring {
    secrets: MemoryStore,
    pub reads: AtomicUsize,
}

impl SecretStore for Keyring {
    fn get(&self, key: &str) -> AppResult<Option<Secret>> {
        self.reads.fetch_add(1, Ordering::SeqCst);
        self.secrets.get(key)
    }

    fn set(&self, key: &str, secret: &Secret) -> AppResult<()> {
        self.secrets.set(key, secret)
    }

    fn delete(&self, key: &str) -> AppResult<()> {
        self.secrets.delete(key)
    }

    fn check(&self) -> AppResult<()> {
        self.secrets.check()
    }
}

pub struct App {
    pub state: Arc<AppState>,
    pub sandbox: Sandbox,
    pub keyring: Arc<Keyring>,
    /// Everything the UI would have received.
    pub seen: Arc<Mutex<Vec<AppEvent>>>,
    receiver: tokio::sync::Mutex<mpsc::UnboundedReceiver<AppEvent>>,
}

#[derive(Default)]
pub struct Options {
    pub limits: Limits,
    pub watch: WatchOptions,
    /// More variables for git.
    pub git_env: Vec<(String, String)>,
}

impl App {
    pub async fn new() -> Self {
        Self::with(Options::default()).await
    }

    pub async fn with(options: Options) -> Self {
        Self::on(Sandbox::new(), options).await
    }

    /// On a computer that was prepared, or that another app has used.
    pub async fn on(sandbox: Sandbox, options: Options) -> Self {
        let keyring: Arc<Keyring> = Arc::default();
        let seen: Arc<Mutex<Vec<AppEvent>>> = Arc::default();
        let (sender, receiver) = mpsc::unbounded_channel();
        let recorded = seen.clone();
        let environment = Environment {
            config_dir: sandbox.path().join("config"),
            program: env!("CARGO_BIN_EXE_jsi-git").into(),
            sink: Arc::new(move |event: AppEvent| {
                recorded.lock().unwrap().push(event.clone());
                let _ = sender.send(event);
            }),
            secrets: keyring.clone(),
            limits: options.limits,
            watch: options.watch,
            git_env: sandbox
                .env()
                .into_iter()
                .map(|(key, value)| (key.into(), value.into()))
                .chain(
                    options
                        .git_env
                        .into_iter()
                        .map(|(key, value)| (key.into(), value.into())),
                )
                .collect(),
        };
        Self {
            state: AppState::start(environment).await.unwrap(),
            sandbox,
            keyring,
            seen,
            receiver: tokio::sync::Mutex::new(receiver),
        }
    }

    /// Adds a repository that the user trusts.
    pub async fn add(&self, path: impl Into<PathBuf>) -> RepoId {
        let path = path.into();
        let found = Unopened::find(&path).unwrap();
        self.state.registry.trust(&found).unwrap();
        let git = self.sandbox.git(self.sandbox.path()).await;
        let location = Location::find(&git, &path, true).await.unwrap();
        self.state.registry.add(location, None).unwrap()
    }

    /// A repository with one commit, in the list.
    pub async fn repo(&self, name: &str) -> (TestRepo, RepoId) {
        let repo = self.sandbox.repo(name);
        repo.commit_file("a.txt", "one\n", "first");
        let id = self.add(repo.path()).await;
        (repo, id)
    }

    /// Waits for an event, and drops those before it.
    pub async fn wait<T>(&self, mut select: impl FnMut(AppEvent) -> Option<T>) -> T {
        let mut receiver = self.receiver.lock().await;
        let waiting = async {
            loop {
                let event = receiver.recv().await.expect("the app is running");
                if let Some(found) = select(event) {
                    return found;
                }
            }
        };
        tokio::time::timeout(PATIENCE, waiting)
            .await
            .expect("the event comes")
    }

    pub async fn wait_for_change(&self, matches: impl Fn(&RepoChanged) -> bool) -> RepoChanged {
        self.wait(|event| match event {
            AppEvent::RepoChanged(change) if matches(&change) => Some(change),
            _ => None,
        })
        .await
    }

    /// Forgets the events received so far, once there are no more for a while.
    pub async fn settle(&self) {
        let mut receiver = self.receiver.lock().await;
        while let Ok(event) =
            tokio::time::timeout(Duration::from_millis(700), receiver.recv()).await
        {
            event.expect("the app is running");
        }
    }

    /// Everything sent to the UI, as it is sent.
    pub fn everything_sent(&self) -> String {
        serde_json::to_string(&*self.seen.lock().unwrap()).unwrap()
            + &serde_json::to_string(&self.state.commands.list(None)).unwrap()
    }
}
