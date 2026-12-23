//! The page: commands called as the UI calls them, with JSON.

use git_core::testkit::TestRepo;
use jsi_git_app::ids::RepoId;
use serde_json::{Value, json};
use tauri::{
    WebviewWindow, WebviewWindowBuilder,
    ipc::{CallbackFn, InvokeBody},
    test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets},
    webview::InvokeRequest,
};

use super::{App, Options};

pub struct Page {
    pub app: App,
    window: WebviewWindow<MockRuntime>,
    _tauri: tauri::App<MockRuntime>,
}

impl Page {
    pub async fn new() -> Self {
        Self::with(Options::default()).await
    }

    pub async fn with(options: Options) -> Self {
        Self::of(App::with(options).await)
    }

    pub fn of(app: App) -> Self {
        let tauri = mock_builder()
            .manage(app.state.clone())
            .invoke_handler(jsi_git_app::handler())
            .build(mock_context(noop_assets()))
            .unwrap();
        let window = WebviewWindowBuilder::new(&tauri, "main", Default::default())
            .build()
            .unwrap();
        Self {
            app,
            window,
            _tauri: tauri,
        }
    }

    pub fn try_call(&self, command: &str, args: Value) -> Result<Value, Value> {
        let request = InvokeRequest {
            cmd: command.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: self.window.url().unwrap(),
            body: InvokeBody::Json(args),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_string(),
        };
        tokio::task::block_in_place(|| get_ipc_response(&self.window, request))
            .map(|body| body.deserialize().unwrap())
    }

    pub fn call(&self, command: &str, args: Value) -> Value {
        self.try_call(command, args)
            .unwrap_or_else(|error| panic!("{command}: {error}"))
    }

    pub async fn repo(&self, name: &str) -> (TestRepo, RepoId) {
        self.app.repo(name).await
    }

    /// Runs an operation, checks that it can be undone, and does so.
    pub fn undone(&self, repo: &TestRepo, command: &str, args: Value, operation: &str) {
        let before = observe(repo);
        let repo_id = args["repoId"].clone();
        self.call(command, args);
        assert_ne!(observe(repo), before, "{command} does something");
        let state = self.call("undo_state", json!({ "repoId": repo_id }));
        assert_eq!(state["undo"]["operation"], operation);
        let outcome = self.call("undo_undo", json!({ "repoId": repo_id, "force": false }));
        assert_eq!(outcome["type"], "done", "{command}");
        assert_eq!(observe(repo), before, "{command}");
    }
}

pub fn observe(repo: &TestRepo) -> Vec<String> {
    let mut config: Vec<String> = repo
        .run(&["config", "--local", "--list"])
        .lines()
        .map(str::to_owned)
        .collect();
    config.sort();
    let commands: [&[&str]; 5] = [
        &["for-each-ref", "--exclude=refs/jsi-git"],
        &["stash", "list", "--format=%H %gs"],
        &["status", "--porcelain=v2", "--branch"],
        &["ls-files", "--stage"],
        &["diff"],
    ];
    let git_dir = repo.run(&["rev-parse", "--absolute-git-dir"]);
    let git_dir = std::path::Path::new(git_dir.trim_end());
    let operations = [
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "rebase-merge/git-rebase-todo",
        "rebase-merge/done",
        "rebase-apply/next",
        "sequencer/todo",
    ];
    let operations = operations.iter().map(|name| {
        let content = std::fs::read_to_string(git_dir.join(name));
        format!("{name}: {content:?}")
    });
    commands
        .iter()
        .map(|args| repo.run(args))
        .chain(operations)
        .chain(config)
        .collect()
}
