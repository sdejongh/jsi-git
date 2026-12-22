//! The commands, called as the page calls them, with JSON.

#![allow(clippy::unwrap_used)]

mod support;

use git_core::testkit::TestRepo;
use jsi_git_app::ids::RepoId;
use serde_json::{Value, json};
use support::App;
use tauri::{
    WebviewWindow, WebviewWindowBuilder,
    ipc::{CallbackFn, InvokeBody},
    test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets},
    webview::InvokeRequest,
};

struct Page {
    app: App,
    window: WebviewWindow<MockRuntime>,
    _tauri: tauri::App<MockRuntime>,
}

impl Page {
    async fn new() -> Self {
        let app = App::new().await;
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

    fn try_call(&self, command: &str, args: Value) -> Result<Value, Value> {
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

    fn call(&self, command: &str, args: Value) -> Value {
        self.try_call(command, args)
            .unwrap_or_else(|error| panic!("{command}: {error}"))
    }

    async fn repo(&self, name: &str) -> (TestRepo, RepoId) {
        self.app.repo(name).await
    }

    /// Runs an operation, checks that it can be undone, and does so.
    fn undone(&self, repo: &TestRepo, command: &str, args: Value, operation: &str) {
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

fn observe(repo: &TestRepo) -> Vec<String> {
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
    commands
        .iter()
        .map(|args| repo.run(args))
        .chain(config)
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn list_of_repositories() {
    let page = Page::new().await;
    let base = page.app.sandbox.path();
    let path = base.join("projets/été");
    let id = page.call(
        "repo_create",
        json!({ "path": path, "initialBranch": "trunk", "bare": false }),
    );
    let group = page.call("group_create", json!({ "name": "Work" }));
    let other = page.app.sandbox.repo("projets/other");
    let other_id = page.call(
        "repo_add",
        json!({ "path": other.path(), "groupId": group["id"] }),
    );
    // The same one, from a folder inside.
    std::fs::create_dir(path.join("src")).unwrap();
    let again = page.call("repo_add", json!({ "path": path.join("src") }));
    assert_eq!(again, id);
    page.call("repo_rename", json!({ "repoId": id, "name": "Summer" }));
    page.call(
        "repo_move",
        json!({ "repoId": id, "groupId": group["id"], "beforeId": other_id }),
    );
    page.call("repo_open", json!({ "repoId": id }));
    page.call("repo_open", json!({ "repoId": other_id }));
    page.call("tab_move", json!({ "repoId": other_id, "beforeId": id }));
    page.call("repo_set_view", json!({ "repoId": id, "view": "history" }));
    page.call(
        "group_rename",
        json!({ "groupId": group["id"], "name": "Travail" }),
    );
    page.call(
        "group_set_collapsed",
        json!({ "groupId": group["id"], "collapsed": true }),
    );
    page.call(
        "group_move",
        json!({ "groupId": group["id"], "beforeId": null }),
    );

    let list = page.call("repo_list", json!({}));
    assert_eq!(
        list["groups"],
        json!([{ "id": group["id"], "name": "Travail", "collapsed": true }])
    );
    assert_eq!(list["repositories"][0]["name"], "Summer");
    assert_eq!(list["repositories"][0]["lastView"], "history");
    assert_eq!(list["repositories"][1]["name"], "other");
    assert_eq!(list["openTabs"], json!([other_id, id]));
    assert_eq!(list["activeTab"], other_id);
    let info = page.call("repo_info", json!({ "repoId": id }));
    assert_eq!(info["isBare"], false);
    let summary = page.call("repo_summary", json!({ "repoId": id }));
    assert_eq!(summary["branch"]["name"], "trunk");
    let found = page.call(
        "repo_scan",
        json!({ "path": base.join("projets"), "maxDepth": 3 }),
    );
    assert_eq!(found.as_array().unwrap().len(), 2);

    page.call("repo_close", json!({ "repoId": other_id }));
    page.call("group_delete", json!({ "groupId": group["id"] }));
    page.call("repo_forget", json!({ "repoId": id }));
    let list = page.call("repo_list", json!({}));
    assert_eq!(list["repositories"].as_array().unwrap().len(), 1);
    assert_eq!(list["openTabs"], json!([]));
    assert!(path.join(".git").exists());
    let error = page
        .try_call("repo_summary", json!({ "repoId": id }))
        .unwrap_err();
    assert_eq!(error["kind"], "notRegistered");
    let error = page
        .try_call("repo_add", json!({ "path": "relative" }))
        .unwrap_err();
    assert_eq!(error["kind"], "invalidInput");
}

#[tokio::test(flavor = "multi_thread")]
async fn host_services() {
    let page = Page::new().await;
    let info = page.call("app_info", json!({}));
    assert_eq!(info["git"]["type"], "found");
    assert_eq!(page.call("app_detect_git", json!({})), info);
    // Not the theme: the mock runtime cannot change it.
    let patch = json!({ "interface": { "language": "fr" }, "fetch": { "automatic": false } });
    let settings = page.call("settings_update", json!({ "patch": patch }));
    assert_eq!(settings["interface"]["language"], "fr");
    assert_eq!(page.call("settings_get", json!({})), settings);
    let bad = json!({ "patch": { "fetch": { "intervalMinutes": 0 } } });
    let error = page.try_call("settings_update", bad).unwrap_err();
    assert_eq!(error["kind"], "invalidSettings");

    assert_eq!(page.call("credential_status", json!({})), Value::Null);
    assert_eq!(page.call("credential_list", json!({})), json!([]));
    let credential = json!({ "kind": "password", "target": "https://a" });
    page.call("credential_forget", json!({ "credential": credential }));
    assert_eq!(page.call("op_list", json!({})), json!([]));
    page.call("op_cancel", json!({ "opId": "1" }));
    let answer = json!({ "promptId": "1", "answer": { "type": "value", "value": "x", "remember": "session" } });
    assert_eq!(
        page.try_call("prompt_reply", answer).unwrap_err()["kind"],
        "promptClosed"
    );
    let answer = json!({ "promptId": "1", "content": null });
    assert_eq!(
        page.try_call("editor_reply", answer).unwrap_err()["kind"],
        "promptClosed"
    );
    assert_eq!(
        page.call("prompt_list", json!({})),
        json!({ "prompts": [], "editors": [] })
    );
    let error = page
        .try_call("app_open_url", json!({ "url": "file:///etc" }))
        .unwrap_err();
    assert_eq!(error["kind"], "invalidInput");

    let (_, id) = page.repo("r").await;
    page.call("status_get", json!({ "repoId": id }));
    let log = page.call("command_log_list", json!({ "repoId": id }));
    assert!(!log.as_array().unwrap().is_empty());
    page.call("command_log_clear", json!({}));
    assert_eq!(
        page.call("command_log_list", json!({ "repoId": null })),
        json!([])
    );
    let result = page.call(
        "console_run",
        json!({ "repoId": id, "opId": "c", "args": ["status"], "confirmed": false }),
    );
    assert_eq!(result, json!({ "exitCode": 0, "truncated": false }));
}

#[tokio::test(flavor = "multi_thread")]
async fn reading() {
    let page = Page::new().await;
    let (repo, id) = page.repo("r").await;
    repo.run(&["tag", "v1"]);
    repo.branch("topic");
    repo.switch("main");
    repo.commit_file("a.txt", "two\n", "second");
    repo.write("a.txt", "three\n");
    let status = page.call(
        "status_get",
        json!({ "repoId": id, "options": { "ignored": true } }),
    );
    assert_eq!(status["files"][0]["path"], "a.txt");
    assert_eq!(
        page.call("operation_list", json!({ "repoId": id })),
        json!([])
    );
    let target = json!({ "type": "unstaged" });
    let files = page.call("diff_files", json!({ "repoId": id, "target": target }));
    assert_eq!(files.as_array().unwrap().len(), 1);
    let diff = page.call(
        "diff_file",
        json!({ "repoId": id, "target": target, "path": "a.txt" }),
    );
    assert!(diff["fingerprint"].is_string());

    let page_one = page.call("history_page", json!({ "repoId": id, "limit": 1 }));
    assert_eq!(page_one["rows"][0]["commit"]["subject"], "second");
    let page_two = page.call(
        "history_page",
        json!({ "repoId": id, "cursor": page_one["next"], "limit": 9 }),
    );
    assert_eq!(page_two["rows"][0]["commit"]["subject"], "first");
    let commit = page.call("history_commit", json!({ "repoId": id, "revision": "v1" }));
    assert_eq!(commit["commit"]["subject"], "first");

    let branches = page.call("branch_list", json!({ "repoId": id }));
    assert_eq!(branches["local"].as_array().unwrap().len(), 2);
    let merged = page.call(
        "branch_list_merged",
        json!({ "repoId": id, "into": "main" }),
    );
    assert_eq!(merged.as_array().unwrap().len(), 2);
    let compared = page.call(
        "branch_compare",
        json!({ "repoId": id, "left": "main", "right": "topic" }),
    );
    assert_eq!(compared["leftTotal"], 1);
    assert_eq!(
        page.call("tag_list", json!({ "repoId": id }))[0]["name"],
        "v1"
    );
    page.call("tag_detail", json!({ "repoId": id, "name": "v1" }));
    page.call("tag_verify", json!({ "repoId": id, "name": "v1" }));
}

#[tokio::test(flavor = "multi_thread")]
async fn index_and_files() {
    let page = Page::new().await;
    let (repo, id) = page.repo("r").await;
    repo.commit_file("b.txt", "b\n", "second");
    repo.write("a.txt", "changed\n");
    let paths = json!({ "repoId": id, "paths": ["a.txt"] });
    page.call("stage_paths", paths.clone());
    assert_eq!(repo.staged("a.txt"), "changed\n");
    page.call("unstage_paths", paths);
    page.call("stage_all", json!({ "repoId": id }));
    page.call("unstage_all", json!({ "repoId": id }));
    let lines = |target: &str| {
        let args = json!({ "repoId": id, "target": { "type": target }, "path": "a.txt" });
        let diff = page.call("diff_file", args);
        let change = json!({ "path": "a.txt", "fingerprint": diff["fingerprint"], "hunks": [{ "hunk": 0 }] });
        json!({ "repoId": id, "change": change })
    };
    page.call("stage_lines", lines("unstaged"));
    assert_eq!(repo.staged("a.txt"), "changed\n");
    page.call("unstage_lines", lines("staged"));

    page.undone(&repo, "discard_lines", lines("unstaged"), "discard");
    let discard = json!({ "repoId": id, "paths": ["a.txt"], "staged": true });
    page.undone(&repo, "discard_paths", discard, "discard");
    let restore = json!({ "repoId": id, "paths": ["a.txt"], "options": { "worktree": true } });
    page.undone(&repo, "restore_paths", restore, "restore");
    for mode in ["soft", "mixed", "hard"] {
        // Soft only shows if something moves.
        let reset = json!({ "repoId": id, "mode": mode, "target": "HEAD~1" });
        page.undone(&repo, "reset_run", reset, "reset");
    }
    let rename = json!({ "repoId": id, "from": "b.txt", "to": "dir/c.txt", "force": false });
    page.undone(&repo, "file_rename", rename, "fileRename");
    let remove = json!({ "repoId": id, "paths": ["a.txt"], "options": { "force": true } });
    page.undone(&repo, "file_remove", remove, "fileRemove");

    repo.write("new.txt", "new\n");
    page.call(
        "file_intent_to_add",
        json!({ "repoId": id, "paths": ["new.txt"] }),
    );
    page.call(
        "file_set_flags",
        json!({ "repoId": id, "paths": ["b.txt"], "skipWorktree": true }),
    );
    let flags = page.call("file_flags", json!({ "repoId": id }));
    assert_eq!(flags[0]["skipWorktree"], true);
    let paths = json!({ "repoId": id, "paths": ["x.log"] });
    assert_eq!(
        page.call("ignore_explain", paths.clone())[0]["ignored"],
        false
    );
    let rule = json!({ "repoId": id, "file": { "type": "gitignore" }, "pattern": "*.log" });
    assert_eq!(page.call("ignore_add", rule), true);
    assert_eq!(page.call("ignore_explain", paths)[0]["ignored"], true);
}

#[tokio::test(flavor = "multi_thread")]
async fn refs_and_stashes() {
    let page = Page::new().await;
    let (repo, id) = page.repo("r").await;
    repo.branch("old");
    repo.switch("main");
    repo.commit_file("a.txt", "two\n", "second");
    page.call(
        "branch_create",
        json!({ "repoId": id, "name": "topic", "options": { "start": "old" } }),
    );
    let move_it = json!({ "repoId": id, "name": "topic", "options": { "force": true } });
    page.undone(&repo, "branch_create", move_it, "branchCreate");
    page.call(
        "branch_set_description",
        json!({ "repoId": id, "name": "topic", "description": "why" }),
    );
    let description = page.call(
        "branch_description",
        json!({ "repoId": id, "name": "topic" }),
    );
    assert!(description.as_str().unwrap().starts_with("why"));
    page.call(
        "branch_set_upstream",
        json!({ "repoId": id, "name": "topic", "upstream": "refs/heads/main" }),
    );
    page.undone(
        &repo,
        "branch_delete",
        json!({ "repoId": id, "name": "topic", "force": true }),
        "branchDelete",
    );
    let rename = json!({ "repoId": id, "from": "topic", "to": "old", "force": true });
    page.undone(&repo, "branch_rename", rename, "branchRename");

    page.call(
        "tag_create",
        json!({ "repoId": id, "name": "v1", "options": { "target": "old" } }),
    );
    page.undone(
        &repo,
        "tag_create",
        json!({ "repoId": id, "name": "v1", "options": { "force": true } }),
        "tagCreate",
    );
    page.undone(
        &repo,
        "tag_delete",
        json!({ "repoId": id, "name": "v1" }),
        "tagDelete",
    );

    repo.write("a.txt", "local\n");
    let target = json!({ "type": "branch", "name": "old" });
    let blocked = page.call("branch_switch", json!({ "repoId": id, "target": target }));
    assert_eq!(blocked["type"], "blocked");
    let discard = json!({ "repoId": id, "target": target, "changes": "discard" });
    page.undone(&repo, "branch_switch", discard, "switch");

    let push = json!({ "repoId": id, "options": { "message": "wip" } });
    let stash = page.call("stash_push", push);
    let list = page.call("stash_list", json!({ "repoId": id }));
    assert_eq!(list[0]["oid"], stash["oid"]);
    let args = json!({ "repoId": id, "stash": stash, "restoreIndex": false });
    page.call("stash_show", args.clone());
    page.undone(&repo, "stash_apply", args.clone(), "stashApply");
    page.undone(&repo, "stash_pop", args.clone(), "stashPop");
    page.undone(
        &repo,
        "stash_branch",
        json!({ "repoId": id, "stash": stash, "name": "from-stash" }),
        "stashBranch",
    );
    page.undone(
        &repo,
        "stash_rename",
        json!({ "repoId": id, "stash": stash, "message": "better" }),
        "stashRename",
    );
    page.undone(&repo, "stash_drop", args, "stashDrop");
    page.undone(&repo, "stash_clear", json!({ "repoId": id }), "stashClear");
}

#[tokio::test(flavor = "multi_thread")]
async fn remotes() {
    let page = Page::new().await;
    let sandbox = &page.app.sandbox;
    let origin = sandbox.repo("origin");
    origin.commit_file("a.txt", "one\n", "first");
    origin.branch("gone");
    origin.switch("main");
    let url = origin.path().to_str().unwrap();
    let path = sandbox.path().join("clone");
    let id = page.call(
        "repo_clone",
        json!({ "url": url, "path": path, "opId": "clone" }),
    );
    let repo = sandbox.at(path);
    assert_eq!(
        page.call("remote_list", json!({ "repoId": id }))[0]["name"],
        "origin"
    );

    // Without a loss, a fetch does not hide what the user did before.
    origin.commit_file("a.txt", "two\n", "second");
    let fetched = page.call("remote_fetch", json!({ "repoId": id, "opId": "fetch" }));
    assert_eq!(fetched[0]["name"], "refs/remotes/origin/main");
    assert_eq!(
        page.call("undo_state", json!({ "repoId": id }))["undo"],
        Value::Null
    );
    page.undone(&repo, "remote_pull", json!({ "repoId": id }), "pull");
    let log = page.call("command_log_list", json!({ "repoId": id }));
    let visible: Vec<&Value> = log
        .as_array()
        .unwrap()
        .iter()
        .filter(|command| command["opId"] == "fetch" && command["isInternal"] == false)
        .collect();
    assert!((1..=4).contains(&visible.len()), "{visible:#?}");

    origin.run(&["branch", "--quiet", "-D", "gone"]);
    let args = json!({ "repoId": id, "name": "origin", "dryRun": true });
    assert_eq!(page.call("remote_prune", args), json!(["origin/gone"]));
    let prune = json!({ "repoId": id, "name": "origin", "dryRun": false });
    page.undone(&repo, "remote_prune", prune, "remotePrune");
    let prune = json!({ "repoId": id, "options": { "prune": true } });
    page.undone(&repo, "remote_fetch", prune, "fetch");

    let destination = page.call(
        "remote_push_destination",
        json!({ "repoId": id, "branch": "main" }),
    );
    assert_eq!(destination["destination"], "refs/heads/main");
    let refs = json!([{ "source": "HEAD", "destination": "refs/heads/new" }]);
    let pushed = page.call(
        "remote_push",
        json!({ "repoId": id, "remote": "origin", "refs": refs }),
    );
    assert_eq!(pushed["refs"][0]["status"], "created");
    repo.run(&["tag", "v1"]);
    let tags = json!({ "repoId": id, "remote": "origin", "names": ["v1"], "force": false });
    assert_eq!(page.call("tag_push", tags.clone())["success"], true);
    let listed = page.call(
        "remote_refs",
        json!({ "repoId": id, "source": { "type": "name", "name": "origin" } }),
    );
    assert_eq!(listed["defaultBranch"], "refs/heads/main");
    assert_eq!(page.call("tag_delete_remote", tags)["success"], true);

    page.call(
        "remote_add",
        json!({ "repoId": id, "name": "second", "url": url }),
    );
    page.call("remote_set_urls", json!({ "repoId": id, "name": "second", "fetch": [url], "push": ["https://example.com/x"] }));
    page.call("remote_set_refspecs", json!({ "repoId": id, "name": "second", "fetch": ["+refs/heads/*:refs/remotes/second/*"], "push": [] }));
    page.call(
        "remote_set_head",
        json!({ "repoId": id, "name": "origin", "head": { "type": "auto" } }),
    );
    page.undone(
        &repo,
        "remote_remove",
        json!({ "repoId": id, "name": "second" }),
        "remoteRemove",
    );
    page.call(
        "remote_rename",
        json!({ "repoId": id, "from": "second", "to": "third" }),
    );
    let mirror = json!({ "repoId": id, "remote": "origin", "options": { "dryRun": true } });
    page.call("remote_push_mirror", mirror);
}

#[tokio::test(flavor = "multi_thread")]
async fn fetching_in_background() {
    let page = Page::new().await;
    let sandbox = &page.app.sandbox;
    let origin = sandbox.repo("origin");
    origin.commit_file("a.txt", "one\n", "first");
    let repo = sandbox.clone_of(&origin, "work");
    let id = page.app.add(repo.path()).await;
    origin.commit_file("a.txt", "two\n", "second");
    page.app.state.fetch_in_background(&id, true).await;
    assert_eq!(repo.rev("origin/main"), origin.rev("main"));
}
