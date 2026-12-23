//! The commands that do more than call `git-core`.

#![allow(clippy::unwrap_used)]

mod support;

use std::fs;

use git_core::{
    GitErrorKind, RepoPath, stage,
    undo::{self, AtRisk, SnapshotRequest, UndoOutcome},
};
use jsi_git_app::{
    commands::{
        console, history, repo,
        undo::{Which, revert},
    },
    error::{AppErrorKind, AppResult},
    events::AppEvent,
    ids::{OpId, RepoId},
};
use support::App;

#[tokio::test(flavor = "multi_thread")]
async fn summary() {
    let app = App::new().await;
    let (repo, id) = app.repo("r").await;
    repo.write("a.txt", "changed");
    repo.write("new.txt", "new");
    let summary = repo::summary(&app.state, &id).await.unwrap();
    assert_eq!((summary.changes, summary.conflicts), (2, 0));
    assert_eq!(summary.branch.name.as_deref(), Some("main"));
    assert_eq!(summary.last_fetched_at, None);
    repo.run(&["checkout", "--quiet", "--", "."]);
    repo.delete("new.txt");
    repo.conflicting_merge();
    let summary = repo::summary(&app.state, &id).await.unwrap();
    assert!(summary.conflicts > 0);
    assert_eq!(summary.operations.len(), 1);

    let bare = app.sandbox.bare("bare.git");
    let bare = app.add(bare.path()).await;
    let summary = repo::summary(&app.state, &bare).await.unwrap();
    assert_eq!(summary.branch.name.as_deref(), Some("main"));
}

#[tokio::test(flavor = "multi_thread")]
async fn missing_repositories() {
    let app = App::new().await;
    let (repo, id) = app.repo("r").await;
    repo::summary(&app.state, &id).await.unwrap();
    let away = app.sandbox.path().join("away");
    fs::rename(repo.path(), &away).unwrap();
    let error = repo::summary(&app.state, &id).await.unwrap_err();
    assert!(error.is_git(GitErrorKind::DirectoryNotFound), "{error:?}");
    assert!(app.state.registry.view().repositories[0].missing);
    // It works again when it comes back.
    fs::rename(&away, repo.path()).unwrap();
    repo::summary(&app.state, &id).await.unwrap();

    // Another repository around it does not take its place.
    let around = app.sandbox.at(repo.path().parent().unwrap().to_owned());
    around.run(&["init", "--quiet"]);
    fs::remove_dir_all(repo.path().join(".git")).unwrap();
    let error = repo::summary(&app.state, &id).await.unwrap_err();
    assert!(error.is_git(GitErrorKind::NotARepository), "{error:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn history_pages() {
    let app = App::new().await;
    let (repo, id) = app.repo("r").await;
    repo.generate_history(25, 5);
    let first = history::page(&app.state, &id, None, None, Some(10), None)
        .await
        .unwrap();
    assert_eq!(first.rows.len(), 10);
    let mut next = first.next.clone();
    let mut count = first.rows.len();
    while let Some(cursor) = next {
        let page = history::page(&app.state, &id, None, Some(cursor), Some(10), None)
            .await
            .unwrap();
        count += page.rows.len();
        next = page.next;
    }
    let total = repo.run(&["rev-list", "--count", "--all"]);
    assert_eq!(count, total.trim().parse::<usize>().unwrap());

    // Reading the same page again is possible, but not that of another repository.
    let again = history::page(&app.state, &id, None, first.next.clone(), Some(10), None);
    again.await.unwrap();
    let (_, other) = app.repo("s").await;
    let error = history::page(&app.state, &other, None, first.next, Some(10), None)
        .await
        .unwrap_err();
    assert!(error.is_git(GitErrorKind::StaleDiff));
}

#[tokio::test(flavor = "multi_thread")]
async fn discarding_can_be_undone() {
    let app = App::new().await;
    let (repo, id) = app.repo("r").await;
    repo.write("a.txt", "precious");
    let paths = [RepoPath::new("a.txt").unwrap()];
    let request = SnapshotRequest::worktree("discard").at_risk(AtRisk::Paths(paths.to_vec()));
    app.state
        .write(&id, "test")
        .undoable(request)
        .run(|git| async move { stage::discard_paths(&git, &paths).await })
        .await
        .unwrap();
    assert_eq!(repo.read("a.txt"), b"one\n");

    let undone = revert(&app.state, &id, Which::Undo, false, None).await;
    assert!(matches!(
        undone.unwrap(),
        UndoOutcome::Done { redo: Some(_) }
    ));
    assert_eq!(repo.read("a.txt"), b"precious");
    revert(&app.state, &id, Which::Redo, false, None)
        .await
        .unwrap();
    assert_eq!(repo.read("a.txt"), b"one\n");
    let nothing = revert(&app.state, &id, Which::Redo, false, None).await;
    assert!(nothing.unwrap_err().is(AppErrorKind::NothingToUndo));
}

/// Cancelling must not prevent from recording what was done.
#[tokio::test(flavor = "multi_thread")]
async fn a_failed_operation_can_be_undone() {
    let app = App::new().await;
    let (repo, id) = app.repo("r").await;
    repo.write("a.txt", "precious");
    let op_id = OpId::new();
    let state = app.state.clone();
    let cancelled = op_id.clone();
    let error = app
        .state
        .write(&id, "test")
        .op(Some(op_id))
        .undoable(SnapshotRequest::worktree("reset"))
        .run(|git| async move {
            git.write("reset").arg("--hard").run().await?;
            state.operations.cancel(&cancelled);
            git.write("status").run().await
        })
        .await
        .unwrap_err();
    assert!(error.is_cancelled());
    let history = undo::history(&repo.git().await).await.unwrap();
    assert!(history.undo.unwrap().finished);
    revert(&app.state, &id, Which::Undo, false, None)
        .await
        .unwrap();
    assert_eq!(repo.read("a.txt"), b"precious");
}

async fn run(
    app: &App,
    id: &RepoId,
    line: &str,
    confirmed: bool,
) -> AppResult<console::ConsoleResult> {
    let args = line.split(' ').map(str::to_owned).collect();
    console::run(&app.state, id, OpId::new(), args, confirmed).await
}

#[tokio::test(flavor = "multi_thread")]
async fn console() {
    let app = App::new().await;
    let (repo, id) = app.repo("r").await;
    let result = run(&app, &id, "log --format=%s", false).await.unwrap();
    assert_eq!((result.exit_code, result.truncated), (0, false));
    let text = app
        .wait(|event| match event {
            AppEvent::ConsoleOutput(output) => Some(output.text),
            _ => None,
        })
        .await;
    assert_eq!(text, "first\n");
    let result = run(&app, &id, "show no-such-revision", false)
        .await
        .unwrap();
    assert_eq!(result.exit_code, 128);

    repo.write("a.txt", "precious");
    repo.write("untracked.txt", "precious");
    run(&app, &id, "reset --hard", false).await.unwrap();
    run(&app, &id, "clean -fd", false).await.unwrap();
    assert!(!repo.exists("untracked.txt"));
    for _ in 0..2 {
        revert(&app.state, &id, Which::Undo, false, None)
            .await
            .unwrap();
    }
    assert_eq!(repo.read("a.txt"), b"precious");
    assert_eq!(repo.read("untracked.txt"), b"precious");

    let error = run(&app, &id, "clean -fdx", false).await.unwrap_err();
    assert!(error.is(AppErrorKind::ConfirmationRequired));
    assert!(repo.exists("untracked.txt"));
    // Nor through an alias.
    repo.run(&["config", "alias.wipe", "clean -d -x"]);
    repo.run(&["config", "alias.destroy", "!rm -rf ."]);
    for alias in ["wipe -f", "destroy", "-c alias.other=!ls other"] {
        let error = run(&app, &id, alias, false).await.unwrap_err();
        assert!(error.is(AppErrorKind::ConfirmationRequired), "{alias}");
    }
    run(&app, &id, "wipe -f", true).await.unwrap();
    assert!(!repo.exists("untracked.txt"));
    // What was confirmed can still be undone as far as a restore point goes.
    revert(&app.state, &id, Which::Undo, false, None)
        .await
        .unwrap();
    assert_eq!(repo.read("untracked.txt"), b"precious");
}

#[tokio::test(flavor = "multi_thread")]
async fn console_does_not_overwrite_a_file_unasked() {
    let app = App::new().await;
    let (_repo, id) = app.repo("r").await;
    let outside = app.sandbox.path().join("outside.tar");
    fs::write(&outside, "precious").unwrap();
    let path = outside.to_str().unwrap().to_owned();
    let args = ["archive", "-o", &path, "HEAD"].map(str::to_owned).to_vec();
    let error = console::run(&app.state, &id, OpId::new(), args.clone(), false)
        .await
        .unwrap_err();
    assert!(error.is(AppErrorKind::ConfirmationRequired));
    assert_eq!(fs::read(&outside).unwrap(), b"precious");
    let result = console::run(&app.state, &id, OpId::new(), args, true)
        .await
        .unwrap();
    assert_eq!(result.exit_code, 0);
    assert_ne!(fs::read(&outside).unwrap(), b"precious");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_confirmed_console_command_keeps_its_restore_point() {
    let app = App::new().await;
    let (repo, id) = app.repo("r").await;
    repo.write("a.txt", "precious");
    run(&app, &id, "reset --hard", true).await.unwrap();
    revert(&app.state, &id, Which::Undo, false, None)
        .await
        .unwrap();
    assert_eq!(repo.read("a.txt"), b"precious");

    // Another repository cannot be saved: confirmed, the rest still is.
    repo.run(&["init", "-q", "nested"]);
    repo.write("nested/b.txt", "lost");
    repo.write("untracked.txt", "precious");
    run(&app, &id, "clean -ffd", true).await.unwrap();
    assert!(!repo.exists("untracked.txt"));
    revert(&app.state, &id, Which::Undo, false, None)
        .await
        .unwrap();
    assert_eq!(repo.read("untracked.txt"), b"precious");
}

#[tokio::test(flavor = "multi_thread")]
async fn notes_removed_from_the_console_come_back() {
    let app = App::new().await;
    let (repo, id) = app.repo("r").await;
    repo.run(&["notes", "add", "-m", "precious"]);
    repo.run(&["config", "alias.status", "!exit 1"]);
    repo.run(&["config", "alias.forget", "notes remove"]);
    // Git ignores an alias with the name of its command, and so does the console.
    let result = run(&app, &id, "status", false).await.unwrap();
    assert_eq!(result.exit_code, 0);
    let result = run(&app, &id, "forget", false).await.unwrap();
    assert_eq!(result.exit_code, 0);
    revert(&app.state, &id, Which::Undo, false, None)
        .await
        .unwrap();
    repo.run(&["notes", "show"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_configuration_is_saved() {
    let app = App::new().await;
    let (_, id) = app.repo("r").await;
    app.state.open(&id).await.unwrap();
    let file = app.sandbox.path().join("config/repositories.json");
    assert!(fs::read_to_string(&file).unwrap().contains(&id.0));
    // Nothing is left behind by the atomic writes.
    let names: Vec<_> = fs::read_dir(file.parent().unwrap())
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    assert_eq!(names, ["repositories.json"]);
}
