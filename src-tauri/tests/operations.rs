//! Order, cancellation and stop of the operations, with real git processes.

#![allow(clippy::unwrap_used)]

mod support;

use std::{
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

use git_core::testkit::TestRepo;
use jsi_git_app::{
    error::{AppErrorKind, AppResult},
    events::AppEvent,
    ids::{OpId, RepoId},
    operations::OpStatus,
};
use support::App;

async fn wait_for(app: &App, op_id: &OpId, status: OpStatus) {
    app.wait(|event| match event {
        AppEvent::OpState(info) if info.op_id == *op_id && info.status == status => Some(()),
        _ => None,
    })
    .await;
}

/// Runs operations that last a little, and returns how many run at most at the same time.
async fn highest_count(app: &App, ids: &[&RepoId], is_write: bool) -> usize {
    let current: Arc<AtomicUsize> = Arc::default();
    let highest: Arc<AtomicUsize> = Arc::default();
    let mut tasks = Vec::new();
    for id in ids {
        // The first use of a repository starts git, which is slow on Windows: the others could end
        // before it begins.
        app.state
            .read(id, "test")
            .run(|_| async { Ok(()) })
            .await
            .unwrap();
    }
    for id in ids {
        for _ in 0..12 {
            let (state, id) = (app.state.clone(), (*id).clone());
            let (current, highest) = (current.clone(), highest.clone());
            tasks.push(tokio::spawn(async move {
                let job = if is_write {
                    state.write(&id, "test")
                } else {
                    state.read(&id, "test")
                };
                job.run(|_| async move {
                    let count = current.fetch_add(1, Ordering::SeqCst) + 1;
                    highest.fetch_max(count, Ordering::SeqCst);
                    tokio::time::sleep(Duration::from_millis(20)).await;
                    current.fetch_sub(1, Ordering::SeqCst);
                    Ok(())
                })
                .await
                .unwrap();
            }));
        }
    }
    for task in tasks {
        task.await.unwrap();
    }
    highest.load(Ordering::SeqCst)
}

#[tokio::test(flavor = "multi_thread")]
async fn writes_are_serialised_and_reads_are_not() {
    let app = App::new().await;
    let (repo, main) = app.repo("r").await;
    repo.run(&["worktree", "add", "--quiet", "../other"]);
    let linked = app.add(app.sandbox.path().join("other")).await;
    let (_, separate) = app.repo("s").await;
    assert_ne!(main, linked);
    // Two worktrees share their refs.
    assert_eq!(highest_count(&app, &[&main, &linked], true).await, 1);
    assert_eq!(highest_count(&app, &[&main, &separate], true).await, 2);
    let reads = highest_count(&app, &[&main], false).await;
    assert!((2..=6).contains(&reads), "{reads}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_queued_operation_can_be_cancelled() {
    let app = App::new().await;
    let (_, id) = app.repo("r").await;
    let (first, second) = (OpId::new(), OpId::new());
    let slow = {
        let (state, id, first) = (app.state.clone(), id.clone(), first.clone());
        tokio::spawn(async move {
            let job = state.write(&id, "test").op(Some(first));
            job.run(|_| async {
                tokio::time::sleep(Duration::from_secs(2)).await;
                Ok(())
            })
            .await
        })
    };
    wait_for(&app, &first, OpStatus::Running).await;

    let duplicate = app.state.write(&id, "test").op(Some(first.clone()));
    let error = duplicate.run(|_| async { Ok(()) }).await.unwrap_err();
    assert!(error.is(AppErrorKind::DuplicateOperation));

    let queued = {
        let (state, id, second) = (app.state.clone(), id.clone(), second.clone());
        tokio::spawn(async move {
            let job = state.write(&id, "test").op(Some(second));
            job.run(|_| async { Ok(()) }).await
        })
    };
    wait_for(&app, &second, OpStatus::Queued).await;
    let list = app.state.operations.list();
    let ids: Vec<OpId> = list.into_iter().map(|info| info.op_id).collect();
    assert!(ids.contains(&first) && ids.contains(&second));
    app.state.operations.cancel(&second);
    assert!(queued.await.unwrap().unwrap_err().is_cancelled());
    slow.await.unwrap().unwrap();
    assert!(app.state.operations.list().is_empty());
}

/// Starts a commit that never ends, and holds the lock of the index meanwhile.
async fn start_endless_commit(app: &App, repo: &TestRepo, id: &RepoId, op_id: &OpId) -> Commit {
    repo.write(
        ".git/hooks/pre-commit",
        "#!/bin/sh\ntrap '' TERM\nsleep 60 &\necho $! >pid\nwait $!\nsleep 60\n",
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let hook = repo.path().join(".git/hooks/pre-commit");
        std::fs::set_permissions(hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    repo.write("a.txt", "changed\n");
    let (state, id, op_id) = (app.state.clone(), id.clone(), op_id.clone());
    let task = tokio::spawn(async move {
        let job = state.write(&id, "test").op(Some(op_id));
        job.run(|git| async move {
            let commit = git.write("commit").args(["--all", "--message=x"]);
            commit.run().await.map(|_| ())
        })
        .await
    });
    let start = Instant::now();
    while !repo.exists("pid") || repo.read("pid").is_empty() {
        assert!(start.elapsed() < support::PATIENCE, "the hook starts");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    task
}

type Commit = tokio::task::JoinHandle<AppResult<()>>;

fn check_nothing_is_left(repo: &TestRepo) {
    assert!(!repo.exists(".git/index.lock"));
    repo.run(&["add", "--all"]);
    #[cfg(target_os = "linux")]
    {
        let pid = String::from_utf8(repo.read("pid")).unwrap();
        let process = std::path::Path::new("/proc").join(pid.trim());
        assert!(!process.exists(), "the child of the hook still runs");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelling_leaves_no_process_and_no_lock() {
    let app = App::new().await;
    let (repo, id) = app.repo("r").await;
    let op_id = OpId::new();
    let commit = start_endless_commit(&app, &repo, &id, &op_id).await;
    assert!(repo.exists(".git/index.lock"));
    app.state.operations.cancel(&op_id);
    assert!(commit.await.unwrap().unwrap_err().is_cancelled());
    check_nothing_is_left(&repo);
}

#[tokio::test(flavor = "multi_thread")]
async fn closing_the_app_stops_everything() {
    let app = App::new().await;
    let (repo, id) = app.repo("r").await;
    let commit = start_endless_commit(&app, &repo, &id, &OpId::new()).await;
    app.state.shut_down().await;
    // Finished already.
    let result = tokio::time::timeout(Duration::from_millis(200), commit).await;
    assert!(result.unwrap().unwrap().unwrap_err().is_cancelled());
    check_nothing_is_left(&repo);
    let late = app.state.read(&id, "test").run(|_| async { Ok(()) }).await;
    assert!(late.unwrap_err().is(AppErrorKind::ShuttingDown));
}
