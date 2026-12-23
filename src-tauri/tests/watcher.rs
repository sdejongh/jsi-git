//! What wakes the UI up, and what does not.

#![allow(clippy::unwrap_used)]

mod support;

use std::time::Duration;

use git_core::{
    log::LogQuery,
    status::{StatusOptions, status},
};
use jsi_git_app::{
    commands,
    events::AppEvent,
    ids::RepoId,
    watcher::{Scope, WatchOptions},
};
use support::{App, Options};

async fn open(app: &App, id: &RepoId) {
    app.state.open(id).await.unwrap();
    // The watches are being set.
    tokio::time::sleep(Duration::from_millis(500)).await;
    app.settle().await;
}

async fn expect(app: &App, id: &RepoId, scope: Scope) {
    app.wait_for_change(|change| change.repo_id == *id && change.scopes.contains(&scope))
        .await;
}

/// The scopes reported until nothing more comes. `change` is what could cause them.
async fn scopes_after(app: &App, change: impl FnOnce()) -> Vec<Scope> {
    app.settle().await;
    app.seen.lock().unwrap().clear();
    change();
    app.settle().await;
    let seen = app.seen.lock().unwrap();
    let mut scopes: Vec<Scope> = seen
        .iter()
        .filter_map(|event| match event {
            AppEvent::RepoChanged(change) => Some(change.scopes.clone()),
            _ => None,
        })
        .flatten()
        .collect();
    scopes.sort();
    scopes.dedup();
    scopes
}

/// The page reads the repository as soon as it is open, while the watches are being set.
#[tokio::test(flavor = "multi_thread")]
async fn changes_while_opening() {
    let app = App::new().await;
    let (repo, id) = app.repo("r").await;
    app.state.open(&id).await.unwrap();
    repo.write("a.txt", "changed at once\n");
    expect(&app, &id, Scope::Status).await;
}

/// Whatever the moment, a change is reported after it was made, and so are the next ones. The files are in
/// new directories, which need watches of their own.
#[tokio::test(flavor = "multi_thread")]
async fn changes_at_any_moment_of_opening() {
    const FILE: &str = "new/deep/er/c.txt";
    let app = App::new().await;
    let seen = || app.seen.lock().unwrap().len();
    let is_reported = |id: &RepoId, since: usize| {
        app.seen.lock().unwrap()[since..].iter().any(|event| {
            matches!(event, AppEvent::RepoChanged(change)
                if change.repo_id == *id && change.scopes.contains(&Scope::Status))
        })
    };
    let mut repos = Vec::new();
    for delay in 0..40 {
        let (repo, id) = app.repo(&format!("r{delay}")).await;
        app.state.open(&id).await.unwrap();
        tokio::time::sleep(Duration::from_millis(delay)).await;
        repo.write(FILE, "c");
        repos.push((delay, repo, id, seen()));
    }
    app.settle().await;
    for (delay, _, id, since) in &repos {
        assert!(is_reported(id, *since), "lost after {delay} ms");
    }
    let since = seen();
    for (_, repo, ..) in &repos {
        repo.write(FILE, "changed");
    }
    app.settle().await;
    for (delay, _, id, _) in &repos {
        assert!(is_reported(id, since), "not watched after {delay} ms");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn changes_from_outside() {
    let app = App::new().await;
    let (repo, id) = app.repo("dépôt 1").await;
    repo.write("sub/dir/b.txt", "b");
    open(&app, &id).await;

    repo.write("sub/dir/b.txt", "changed");
    expect(&app, &id, Scope::Status).await;
    // In a directory created after the start.
    repo.write("new/deep/c.txt", "c");
    expect(&app, &id, Scope::Status).await;
    let scopes = scopes_after(&app, || repo.write("new/deep/c.txt", "changed")).await;
    assert_eq!(scopes, [Scope::Status]);
    let scopes = scopes_after(&app, || {
        repo.run(&["add", "sub"]);
    });
    assert_eq!(scopes.await, [Scope::Status]);
    repo.run(&["commit", "--quiet", "--message=x"]);
    expect(&app, &id, Scope::Refs).await;
    app.settle().await;

    // In a directory of refs that did not exist.
    repo.run(&["branch", "feature/a/one"]);
    expect(&app, &id, Scope::Refs).await;
    app.settle().await;
    repo.run(&["branch", "feature/a/two"]);
    expect(&app, &id, Scope::Refs).await;
    app.settle().await;

    repo.run(&["config", "user.name", "x"]);
    expect(&app, &id, Scope::Config).await;
    repo.run(&["stash", "push", "--include-untracked"]);
    expect(&app, &id, Scope::Stash).await;
    repo.run(&["bisect", "start"]);
    expect(&app, &id, Scope::Operation).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn noise_is_ignored() {
    let app = App::new().await;
    let (repo, id) = app.repo("r").await;
    repo.commit_file(".gitignore", "/build/\n*.log\n", "ignore");
    repo.write("build/deep/x.o", "x");
    open(&app, &id).await;

    let scopes = scopes_after(&app, || {
        repo.write("build/deep/x.o", "changed");
        repo.write("build/new/y.o", "y");
        repo.write("a.log", "x");
        repo.write(".git/index.lock", "");
        repo.delete(".git/index.lock");
        repo.run_with_stdin(&["hash-object", "-w", "--stdin"], b"object");
    });
    assert_eq!(scopes.await, []);

    // Once it is not ignored any more, it counts.
    repo.write(".gitignore", "*.log\n");
    expect(&app, &id, Scope::Status).await;
    app.settle().await;
    repo.write("build/deep/x.o", "again");
    expect(&app, &id, Scope::Status).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn reading_does_not_wake_it_up() {
    let app = App::new().await;
    let (repo, id) = app.repo("r").await;
    open(&app, &id).await;
    // The same content with another date, which `git status` normally records in the index.
    tokio::time::sleep(Duration::from_millis(1100)).await;
    repo.write("a.txt", "one\n");
    app.settle().await;
    app.seen.lock().unwrap().clear();

    commands::repo::summary(&app.state, &id).await.unwrap();
    commands::history::page(&app.state, &id, Some(LogQuery::default()), None, None, None)
        .await
        .unwrap();
    let options = StatusOptions::default();
    app.state
        .read(&id, "test")
        .run(|git| async move { status(&git, &options).await })
        .await
        .unwrap();
    assert_eq!(scopes_after(&app, || {}).await, []);
    app.settle().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn linked_worktrees() {
    let app = App::new().await;
    let (repo, _) = app.repo("r").await;
    repo.run(&["worktree", "add", "--quiet", "../other"]);
    let other = app.sandbox.at(app.sandbox.path().join("other"));
    let linked = app.add(other.path()).await;
    open(&app, &linked).await;

    other.write("a.txt", "changed");
    expect(&app, &linked, Scope::Status).await;
    app.settle().await;
    other.run(&["add", "--all"]);
    expect(&app, &linked, Scope::Status).await;
    app.settle().await;
    // The refs are shared.
    repo.run(&["branch", "new"]);
    expect(&app, &linked, Scope::Refs).await;
    // The files are not.
    let scopes = scopes_after(&app, || repo.write("a.txt", "changed"));
    assert_eq!(scopes.await, []);
}

#[tokio::test(flavor = "multi_thread")]
async fn polling_when_watches_run_out() {
    let app = App::with(Options {
        watch: WatchOptions {
            max_directories: 0,
            poll: Duration::from_millis(200),
            ..WatchOptions::default()
        },
        ..Options::default()
    })
    .await;
    let (repo, id) = app.repo("r").await;
    open(&app, &id).await;
    repo.write("a.txt", "changed");
    expect(&app, &id, Scope::Status).await;
    app.settle().await;
    repo.write("a.txt", "changed again");
    expect(&app, &id, Scope::Status).await;
    assert_eq!(scopes_after(&app, || {}).await, []);
}

#[tokio::test(flavor = "multi_thread")]
async fn closed_repositories() {
    let app = App::new().await;
    let (repo, id) = app.repo("r").await;
    open(&app, &id).await;
    app.state.watcher.close(&id);
    let scopes = scopes_after(&app, || repo.write("a.txt", "changed"));
    assert_eq!(scopes.await, []);
    // The operations of the app itself are reported anyway.
    app.state
        .write(&id, "test")
        .run(|_| async { Ok(()) })
        .await
        .unwrap();
    expect(&app, &id, Scope::Status).await;
}
