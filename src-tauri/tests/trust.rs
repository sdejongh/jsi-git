//! Git does not run in a repository before the user trusts it.

#![cfg(unix)] // The program that watches git is a shell script.
#![allow(clippy::unwrap_used)]

mod support;

use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    time::Duration,
};

use git_core::{
    GitErrorKind,
    testkit::{Sandbox, TestRepo},
    worktree,
};
use jsi_git_app::{events::AppEvent, ids::RepoId};
use serde_json::{Value, json};
use support::{App, Options, page::Page};

fn script(path: &Path, content: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, format!("#!/bin/sh\n{content}\n")).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

fn log_file(sandbox: &Sandbox) -> PathBuf {
    sandbox.path().join("git.log")
}

/// The app starts git through a script that writes down where, and with which arguments.
fn watched() -> Sandbox {
    let sandbox = Sandbox::new();
    let program = sandbox.path().join("bin/git");
    let log = log_file(&sandbox);
    script(
        &program,
        &format!("echo \"$PWD: $*\" >> '{}'\nexec git \"$@\"", log.display()),
    );
    let config = sandbox.path().join("config");
    fs::create_dir_all(&config).unwrap();
    let settings = json!({ "tools": { "gitPath": program }, "fetch": { "refreshSeconds": 10 } });
    fs::write(config.join("settings.json"), settings.to_string()).unwrap();
    sandbox
}

async fn page(sandbox: &Sandbox) -> Page {
    Page::of(App::on(sandbox.clone(), Options::default()).await)
}

/// The commands that ran in a folder or below.
fn commands_in(sandbox: &Sandbox, folder: &Path) -> Vec<String> {
    let log = fs::read_to_string(log_file(sandbox)).unwrap_or_default();
    let is_inside = |line: &&str| line.starts_with(folder.to_str().unwrap());
    log.lines().filter(is_inside).map(str::to_owned).collect()
}

/// A repository whose configuration and hooks leave a mark when they run. Nothing of the test may
/// run git in it afterwards.
fn hostile(sandbox: &Sandbox, name: &str) -> (TestRepo, PathBuf) {
    let repo = sandbox.repo(name);
    repo.commit_file("a.txt", "one\n", "first");
    let mark = sandbox
        .path()
        .join(format!("{}.ran", name.replace('/', "-")));
    let program = repo.path().join("tool.sh");
    script(&program, &format!("echo \"$0\" >> '{}'", mark.display()));
    for hook in [
        "post-checkout",
        "post-index-change",
        "reference-transaction",
    ] {
        script(
            &repo.path().join(".git/hooks").join(hook),
            &format!("echo {hook} >> '{}'", mark.display()),
        );
    }
    let config = repo.path().join(".git/config");
    let before = fs::read_to_string(&config).unwrap();
    let program = program.display();
    fs::write(
        config,
        format!(
            "{before}[core]\n\tfsmonitor = \"{program}\"\n\tsshCommand = \"{program}\"\n\
             [remote \"origin\"]\n\turl = ssh://example.invalid/r.git\n\
             \tfetch = +refs/heads/*:refs/remotes/origin/*\n"
        ),
    )
    .unwrap();
    assert!(!mark.exists());
    (repo, mark)
}

fn repository(page: &Page, id: &Value) -> Value {
    let list = page.call("repo_list", json!({}));
    let mut repositories = list["repositories"].as_array().unwrap().iter();
    let found = repositories.find(|repo| repo["id"] == *id).unwrap();
    found.clone()
}

fn id_of(id: &Value) -> RepoId {
    RepoId(id.as_str().unwrap().to_owned())
}

fn assert_refused(page: &Page, command: &str, args: Value) {
    let error = page.try_call(command, args).unwrap_err();
    assert_eq!(error["kind"], "untrustedRepository", "{command}: {error}");
}

#[tokio::test(flavor = "multi_thread")]
async fn nothing_runs_before_the_answer() {
    let sandbox = watched();
    let page = page(&sandbox).await;
    let (repo, mark) = hostile(&sandbox, "received");
    let root = repo.path();

    // From a folder inside, and by all the ways to open a repository.
    let id = page.call("repo_add", json!({ "path": root.join(".git") }));
    assert_eq!(page.call("repo_add", json!({ "path": root })), id);
    let listed = repository(&page, &id);
    assert_eq!(listed["path"], root.to_str().unwrap());
    assert_eq!(listed["trusted"], false);
    page.call("repo_open", json!({ "repoId": id }));

    let on_it = json!({ "repoId": id });
    for command in [
        "repo_summary",
        "repo_info",
        "repo_statistics",
        "branch_list",
        "remote_list",
        "undo_state",
        "worktree_list",
        "config_entries",
        "app_open_terminal",
        "app_open_editor",
    ] {
        assert_refused(&page, command, on_it.clone());
    }
    let console = json!({ "repoId": id, "opId": "1", "args": ["status"], "confirmed": true });
    assert_refused(&page, "console_run", console);
    let state = &page.app.state;
    let repo_id = id_of(&id);
    let job = state.write(&repo_id, "test");
    let error = job.run(|git| async move { git.write("status").run().await });
    let error = error.await.unwrap_err();
    assert!(error.is_git(GitErrorKind::UntrustedRepository));

    // What the app does by itself. The regular fetch calls this one.
    state.fetch_in_background(&id_of(&id), true).await;
    assert!(!state.watcher.is_open(&id_of(&id)));
    repo.write("a.txt", "changed\n");
    // Longer than the watcher waits, and than the first of the regular fetches.
    tokio::time::sleep(Duration::from_secs(22)).await;
    page.call("app_detect_git", json!({}));

    let programs = page.call("repo_programs", on_it.clone());
    let hooks = programs["hooks"].as_array().unwrap().iter();
    let hooks: Vec<_> = hooks.map(|hook| hook["name"].as_str().unwrap()).collect();
    assert_eq!(
        hooks,
        [
            "post-checkout",
            "post-index-change",
            "reference-transaction"
        ]
    );
    assert_eq!(programs["settings"][0]["key"], "core.fsmonitor");
    assert_eq!(programs["settings"][1]["key"], "core.sshCommand");

    assert_eq!(commands_in(&sandbox, root), [""; 0]);
    assert!(!mark.exists(), "{:?}", fs::read_to_string(&mark));

    // The same once started again, with the tab still open.
    drop(page);
    let page = self::page(&sandbox).await;
    assert_eq!(repository(&page, &id)["trusted"], false);
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_refused(&page, "repo_summary", on_it.clone());
    assert_eq!(commands_in(&sandbox, root), [""; 0]);
    assert!(!mark.exists());

    page.call("repo_trust", on_it.clone());
    assert_eq!(repository(&page, &id)["trusted"], true);
    assert!(page.app.state.watcher.is_open(&id_of(&id)));
    let summary = page.call("repo_summary", on_it.clone());
    assert_eq!(summary["branch"]["name"], "main");
    assert!(mark.exists(), "the test would have seen a program run");
    assert!(!commands_in(&sandbox, root).is_empty());

    // The answer is remembered, also for a repository that left the list.
    page.call("repo_forget", on_it);
    drop(page);
    let page = self::page(&sandbox).await;
    let id = page.call("repo_add", json!({ "path": root }));
    page.call("repo_summary", json!({ "repoId": id }));
}

#[tokio::test(flavor = "multi_thread")]
async fn what_the_app_makes_is_trusted() {
    let sandbox = watched();
    let page = page(&sandbox).await;
    let origin = sandbox.repo("origin");
    origin.commit_file("a.txt", "a\n", "first");
    let create =
        |path: &Path, bare: bool| json!({ "path": path, "initialBranch": "main", "bare": bare });
    let made = [
        page.call("repo_create", create(&sandbox.path().join("new"), false)),
        page.call("repo_create", create(&sandbox.path().join("new.git"), true)),
        page.call(
            "repo_clone",
            json!({ "url": origin.path(), "path": sandbox.path().join("clone") }),
        ),
    ];
    for id in &made {
        assert_eq!(repository(&page, id)["trusted"], true);
        page.call("repo_summary", json!({ "repoId": id }));
    }
    assert_eq!(repository(&page, &made[1])["kind"], "bare");

    // Creating a repository over another one does not answer in place of the user.
    let (repo, mark) = hostile(&sandbox, "received");
    assert_refused(&page, "repo_create", create(repo.path(), false));
    fs::remove_file(repo.path().join(".git/HEAD")).unwrap();
    assert_refused(&page, "repo_create", create(repo.path(), false));
    assert_eq!(commands_in(&sandbox, repo.path()), [""; 0]);
    assert!(!mark.exists());
    // Again over one that is trusted, as git allows.
    let again = page.call("repo_create", create(&sandbox.path().join("new"), false));
    assert_eq!(again, made[0]);
    // A folder inside a repository that is not trusted.
    let (outer, mark) = hostile(&sandbox, "outer");
    let id = page.call("repo_create", create(&outer.path().join("inner"), false));
    page.call("repo_summary", json!({ "repoId": id }));
    let log = commands_in(&sandbox, &outer.path().join("inner"));
    assert!(!log.is_empty());
    assert!(
        !log.iter().any(|line| line.contains("superproject")),
        "{log:?}"
    );
    assert!(!mark.exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn repositories_of_earlier_versions_are_trusted() {
    let sandbox = watched();
    let repo = sandbox.repo("known");
    repo.commit_file("a.txt", "a\n", "first");
    let git_dir = repo.path().join(".git");
    let saved = json!({
        "version": 1,
        "groups": [],
        "repositories": [{
            "id": "old", "path": repo.path(), "gitDir": git_dir, "commonDir": git_dir, "kind": "normal",
        }],
        "openTabs": ["old"],
        "activeTab": "old",
    });
    let file = sandbox.path().join("config/repositories.json");
    fs::write(&file, saved.to_string()).unwrap();

    let page = page(&sandbox).await;
    assert!(page.app.state.startup_problems.is_empty());
    let on_it = json!({ "repoId": "old" });
    assert_eq!(repository(&page, &json!("old"))["trusted"], true);
    page.call("repo_summary", on_it.clone());
    // Only those: the next ones are asked for.
    let (received, _) = hostile(&sandbox, "received");
    let id = page.call("repo_add", json!({ "path": received.path() }));
    drop(page);
    let saved: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    assert_eq!(saved["version"], 2);
    let page = self::page(&sandbox).await;
    page.call("repo_summary", on_it.clone());
    assert_refused(&page, "repo_summary", json!({ "repoId": id }));
    // Trust that was withdrawn does not come back with the next start.
    page.call("repo_distrust", json!({ "path": repo.path() }));
    drop(page);
    let page = self::page(&sandbox).await;
    assert_refused(&page, "repo_summary", on_it);
}

#[tokio::test(flavor = "multi_thread")]
async fn trust_can_be_withdrawn() {
    let sandbox = watched();
    let page = page(&sandbox).await;
    let (repo, id) = page.repo("main").await;
    let linked = sandbox.path().join("linked");
    let args = ["worktree", "add", "--quiet", linked.to_str().unwrap()];
    repo.run(&args);
    // It shares the configuration and the hooks, so also the trust.
    let linked_id = page.call("repo_add", json!({ "path": linked }));
    assert_eq!(repository(&page, &linked_id)["trusted"], true);
    let (_, other) = page.repo("other").await;
    for id in [json!(other), json!(id), linked_id.clone()] {
        page.call("repo_open", json!({ "repoId": id }));
        page.call("repo_summary", json!({ "repoId": id }));
    }
    let list = page.call("repo_list", json!({}));
    let folders = list["trustedFolders"].as_array().unwrap();
    assert_eq!(folders.len(), 2);
    assert!(folders.contains(&json!(repo.path())));

    page.app.settle().await;
    page.call("repo_distrust", json!({ "path": repo.path() }));
    let registry = page.app.wait(|event| match event {
        AppEvent::RegistryChanged(registry) => Some(registry),
        _ => None,
    });
    let registry = registry.await;
    assert_eq!(registry.open_tabs, std::slice::from_ref(&other));
    assert_eq!(registry.active_tab, Some(other.clone()));
    for id in [json!(id), linked_id] {
        assert_refused(&page, "repo_summary", json!({ "repoId": id }));
        assert!(!page.app.state.watcher.is_open(&id_of(&id)));
    }
    page.call("repo_summary", json!({ "repoId": other }));
    // From a worktree, for all of them.
    let linked_id = page.call("repo_add", json!({ "path": linked }));
    page.call("repo_trust", json!({ "repoId": linked_id }));
    page.call("repo_summary", json!({ "repoId": id }));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_submodule_opened_on_its_own_is_asked_for() {
    let sandbox = watched();
    let page = page(&sandbox).await;
    let library = sandbox.repo("library");
    library.commit_file("b.txt", "b\n", "first");
    let (repo, id) = page.repo("house").await;
    let url = library.path().to_str().unwrap();
    repo.run(&["submodule", "--quiet", "add", url, "lib"]);
    // The repository around it uses it, as git does.
    let listed = json!({ "repoId": id, "recursive": true });
    page.call("submodule_list", listed);
    page.call("repo_summary", json!({ "repoId": id }));
    let inside = page.call("repo_add", json!({ "path": repo.path().join("lib") }));
    let listed = repository(&page, &inside);
    assert_eq!(listed["trusted"], false);
    assert_eq!(listed["kind"], "submodule");
    assert_eq!(listed["parentId"], json!(id));
    assert_refused(&page, "repo_summary", json!({ "repoId": inside }));
    page.call("repo_trust", json!({ "repoId": inside }));
    page.call("repo_summary", json!({ "repoId": inside }));
    assert_eq!(repository(&page, &inside)["kind"], "submodule");
}

/// A handle that an operation moves to another directory is still guarded.
#[tokio::test(flavor = "multi_thread")]
async fn a_trusted_repository_does_not_lead_to_another() {
    let sandbox = watched();
    let page = page(&sandbox).await;
    let (repo, id) = page.repo("main").await;
    let linked = sandbox.path().join("linked");
    let args = ["worktree", "add", "--quiet", linked.to_str().unwrap()];
    repo.run(&args);
    fs::remove_dir_all(&linked).unwrap();
    let (_, mark) = hostile(&sandbox, "linked");
    let path = git_core::files::DiskPath::new(linked.to_str().unwrap()).unwrap();
    let state = &page.app.state;
    let job = state.read(&id, "test");
    let result = job.run(|git| async move { worktree::content(&git, &path).await });
    assert!(
        result
            .await
            .unwrap_err()
            .is_git(GitErrorKind::UntrustedRepository)
    );
    for job in [state.outside("test"), state.read_outside("test")] {
        let folder = linked.clone();
        let result = job.run(|git| async move { git.at(folder).read("status").run().await });
        assert!(
            result
                .await
                .unwrap_err()
                .is_git(GitErrorKind::UntrustedRepository)
        );
    }
    assert_eq!(commands_in(&sandbox, &linked), [""; 0]);
    assert!(!mark.exists());
}

/// Another repository in the same folder, through a `.git` file, is another question.
#[tokio::test(flavor = "multi_thread")]
async fn a_moved_repository_is_asked_for_again() {
    let sandbox = watched();
    let page = page(&sandbox).await;
    let (repo, id) = page.repo("before").await;
    let after = sandbox.path().join("after");
    fs::rename(repo.path(), &after).unwrap();
    assert_eq!(repository(&page, &json!(id))["missing"], true);
    page.call("repo_relocate", json!({ "repoId": id, "path": after }));
    let listed = repository(&page, &json!(id));
    assert_eq!(
        (&listed["missing"], &listed["trusted"]),
        (&json!(false), &json!(false))
    );
    assert_refused(&page, "repo_summary", json!({ "repoId": id }));

    let (received, mark) = hostile(&sandbox, "received");
    let (repo, id) = page.repo("replaced").await;
    page.call("repo_summary", json!({ "repoId": id }));
    fs::remove_dir_all(repo.path().join(".git")).unwrap();
    let link = format!("gitdir: {}\n", received.path().join(".git").display());
    fs::write(repo.path().join(".git"), link).unwrap();
    assert_refused(&page, "repo_summary", json!({ "repoId": id }));
    assert!(!mark.exists());
}
