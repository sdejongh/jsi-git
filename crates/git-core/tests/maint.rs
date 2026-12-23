#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind,
    maint::{
        FsckIssue, FsckOptions, GcOptions, MaintenanceTask, MultiPackIndexAction, RepackOptions,
        bugreport, count_objects, diagnose, fsck, gc, largest_objects, multi_pack_index, pack_refs,
        prune, repack, run_maintenance, set_fsmonitor, set_untracked_cache, status_acceleration,
        verify_commit_graph, write_commit_graph,
    },
    testkit::{Sandbox, TestRepo},
};

/// A commit kept only by a restore point, and a blob kept by nothing.
fn with_snapshot_and_garbage(repo: &TestRepo) -> (String, String) {
    repo.commit_file("a", "1", "one");
    let lost = repo.commit_file("secret", "only in the snapshot", "snapshot");
    repo.run(&["update-ref", "refs/jsi-git/undo/1", &lost]);
    repo.run(&["reset", "--quiet", "--hard", "HEAD~1"]);
    repo.run(&["reflog", "expire", "--expire=now", "--all"]);
    let garbage = repo
        .run_with_stdin(&["hash-object", "-w", "--stdin"], b"nothing keeps me")
        .trim()
        .to_owned();
    (lost, garbage)
}

fn exists(repo: &TestRepo, object: &str) -> bool {
    repo.try_run(&["cat-file", "-e", object]).code == 0
}

#[tokio::test]
async fn cleanups_keep_restore_points() {
    let sandbox = Sandbox::new();
    // As hostile as it gets.
    for (key, value) in [
        ("gc.pruneExpire", "now"),
        ("gc.reflogExpire", "now"),
        ("gc.reflogExpireUnreachable", "now"),
        ("gc.auto", "1"),
    ] {
        sandbox.set_global_config(key, value);
    }
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    let (snapshot, garbage) = with_snapshot_and_garbage(&repo);

    let listed = prune(&git, Some("now"), true).await.unwrap();
    assert!(listed.contains(&garbage) && !listed.contains(&snapshot));
    assert!(exists(&repo, &garbage));
    prune(&git, Some("now"), false).await.unwrap();
    assert!(!exists(&repo, &garbage));

    let (_, garbage) = (snapshot.clone(), {
        repo.run_with_stdin(&["hash-object", "-w", "--stdin"], b"again")
            .trim()
            .to_owned()
    });
    let options = GcOptions {
        prune: Some("now".into()),
        aggressive: true,
        ..GcOptions::default()
    };
    gc(&git, &options).await.unwrap();
    assert!(!exists(&repo, &garbage));
    pack_refs(&git).await.unwrap();
    let repacking = RepackOptions {
        all: true,
        delete_redundant: true,
        recompute: true,
        ..RepackOptions::default()
    };
    repack(&git, &repacking).await.unwrap();
    gc(&git, &options).await.unwrap();
    run_maintenance(&git, &[MaintenanceTask::Gc], false)
        .await
        .unwrap();
    assert!(exists(&repo, &snapshot), "the restore point survives");
    assert_eq!(
        repo.run(&["cat-file", "blob", &format!("{snapshot}:secret")]),
        "only in the snapshot"
    );
    let report = fsck(&git, &FsckOptions::default()).await.unwrap();
    assert!(
        report.is_healthy && report.findings.is_empty(),
        "{report:?}"
    );
}

#[tokio::test]
async fn a_cleanup_can_keep_all_that_is_recoverable() {
    let sandbox = Sandbox::new();
    for (key, value) in [
        ("gc.pruneExpire", "now"),
        ("gc.reflogExpire", "now"),
        ("gc.reflogExpireUnreachable", "now"),
        ("gc.refs/heads/*.reflogExpireUnreachable", "now"),
    ] {
        sandbox.set_global_config(key, value);
    }
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    repo.commit_file("a", "1", "one");
    let (_, garbage) = with_snapshot_and_garbage(&repo);
    let lost = repo.commit_file("b", "2", "left behind");
    repo.run(&["reset", "--quiet", "--hard", "HEAD~1"]);
    let reflog = repo.run(&["reflog"]);
    // Also one that is only in a pack, which a repack could leave behind.
    let packed = repo
        .run_with_stdin(
            &["hash-object", "-w", "--stdin"],
            b"packed, kept by nothing",
        )
        .trim()
        .to_owned();
    repo.run_with_stdin(
        &["pack-objects", "--quiet", ".git/objects/pack/pack"],
        packed.as_bytes(),
    );
    repo.run(&["prune-packed"]);

    let options = GcOptions {
        prune: Some("never".into()),
        keep_reflogs: true,
        ..GcOptions::default()
    };
    assert!(options.keeps_everything());
    gc(&git, &options).await.unwrap();
    // Where unused objects end up depends on the version: loose before git 2.41, in a cruft pack
    // since. Only that they can still be read matters.
    assert!(count_objects(&git).await.unwrap().in_pack > 0);
    assert!(exists(&repo, &lost));
    assert_eq!(
        repo.run(&["cat-file", "blob", &garbage]),
        "nothing keeps me"
    );
    assert_eq!(
        repo.run(&["cat-file", "blob", &packed]),
        "packed, kept by nothing"
    );
    assert_eq!(repo.run(&["reflog"]), reflog);

    // What git does on its own.
    let options = GcOptions::default();
    assert!(!options.keeps_everything());
    gc(&git, &options).await.unwrap();
    assert!(!exists(&repo, &lost) && !exists(&repo, &garbage) && !exists(&repo, &packed));
}

#[tokio::test]
async fn statistics_and_indexes() {
    let sandbox = Sandbox::new();
    sandbox.set_global_config("log.showRoot", "false");
    sandbox.set_global_config("log.diffMerges", "off");
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    // Empty repository.
    assert!(largest_objects(&git, 5).await.unwrap().is_empty());
    assert_eq!(count_objects(&git).await.unwrap().loose, 0);
    assert!(
        fsck(&git, &FsckOptions::default())
            .await
            .unwrap()
            .is_healthy
    );

    let big = "x".repeat(5000);
    let name = if cfg!(windows) {
        "gros é"
    } else {
        "gros é\nfichier"
    };
    repo.commit_file(name, &big, "big");
    repo.run(&["mv", name, "renamed"]);
    repo.commit_all("rename");
    repo.commit_file("small", "s", "small");
    let largest = largest_objects(&git, 1).await.unwrap();
    assert_eq!(largest.len(), 1);
    assert_eq!(largest[0].size, 5000);
    let paths: Vec<_> = largest[0].paths.iter().map(|path| path.display()).collect();
    assert!(paths.contains(&name.to_owned()), "{paths:?}");
    assert!(paths.contains(&"renamed".to_owned()), "{paths:?}");
    assert!(count_objects(&git).await.unwrap().loose > 0);

    write_commit_graph(&git, true).await.unwrap();
    verify_commit_graph(&git).await.unwrap();
    repack(
        &git,
        &RepackOptions {
            all: true,
            ..RepackOptions::default()
        },
    )
    .await
    .unwrap();
    multi_pack_index(&git, MultiPackIndexAction::Write)
        .await
        .unwrap();
    multi_pack_index(&git, MultiPackIndexAction::Verify)
        .await
        .unwrap();
    assert!(count_objects(&git).await.unwrap().in_pack > 0);
}

#[tokio::test]
async fn fsck_reports_dangling_and_missing_objects() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "content", "one");
    let dangling = repo
        .run_with_stdin(&["hash-object", "-w", "--stdin"], b"alone")
        .trim()
        .to_owned();
    let git = repo.git().await;
    let report = fsck(&git, &FsckOptions::default()).await.unwrap();
    assert!(report.is_healthy);
    assert!(report.findings.iter().any(|finding| {
        finding.issue == FsckIssue::Dangling && finding.oid.as_deref() == Some(&dangling)
    }));
    let blob = repo.rev("HEAD:a");
    std::fs::remove_file(
        repo.path()
            .join(".git/objects")
            .join(&blob[..2])
            .join(&blob[2..]),
    )
    .unwrap();
    let report = fsck(&git, &FsckOptions::default()).await.unwrap();
    assert!(!report.is_healthy);
    assert!(report.findings.iter().any(|finding| {
        finding.issue == FsckIssue::Missing && finding.oid.as_deref() == Some(&blob)
    }));
}

#[tokio::test]
async fn bare_repository() {
    let sandbox = Sandbox::new();
    let origin = sandbox.repo("origin");
    origin.commit_file("a", "content", "one");
    let bare = sandbox.bare("nu é.git");
    let git = bare.git().await;
    assert!(largest_objects(&git, 3).await.unwrap().is_empty());
    gc(&git, &GcOptions::default()).await.unwrap();
    origin.run(&["push", "--quiet", bare.path().to_str().unwrap(), "main"]);
    assert_eq!(largest_objects(&git, 3).await.unwrap().len(), 1);
    gc(&git, &GcOptions::default()).await.unwrap();
    assert!(
        fsck(&git, &FsckOptions::default())
            .await
            .unwrap()
            .is_healthy
    );
}

#[tokio::test]
async fn reports() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "one");
    let git = repo.git().await;
    let directory = sandbox.path().join("rapports é");
    std::fs::create_dir(&directory).unwrap();
    let report = bugreport(&git, &directory).await.unwrap();
    assert!(std::path::Path::new(&report).is_file(), "{report}");
    let archive = diagnose(&git, &directory, false).await.unwrap();
    assert!(std::path::Path::new(&archive).is_file(), "{archive}");
    assert!(diagnose(&git, "relative".as_ref(), false).await.is_err());
}

#[tokio::test]
async fn acceleration_settings() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "one");
    let git = repo.git().await;
    set_untracked_cache(&git, true).await.unwrap();
    let status = status_acceleration(&git).await.unwrap();
    assert_eq!(status.untracked_cache.as_deref(), Some("true"));
    set_untracked_cache(&git, false).await.unwrap();
    // Starting a daemon is left to git status: only the setting is checked here.
    if status.fsmonitor_supported {
        set_fsmonitor(&git, false).await.unwrap();
    } else {
        let error = set_fsmonitor(&git, true).await.unwrap_err();
        assert_eq!(error.kind, GitErrorKind::Unsupported);
    }
}

/// Scheduling goes to a file through git's test hook: the real crontab and timers are never used.
#[cfg(unix)]
#[tokio::test]
async fn schedule_and_scalar_use_a_fake_scheduler() {
    use git_core::maint::{
        MaintenanceScheduler, register, registered, scalar_list, scalar_register,
        scalar_unregister, start_schedule, stop_schedule, unregister,
    };
    use std::os::unix::fs::PermissionsExt;
    let sandbox = Sandbox::new();
    let crontab = sandbox.path().join("fake-crontab");
    let table = sandbox.path().join("table");
    std::fs::write(
        &crontab,
        format!(
            "#!/bin/sh\nif [ \"$1\" = -l ]; then cat '{0}' 2>/dev/null; else cat \"${{1:--}}\" > '{0}'; fi\n",
            table.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&crontab, std::fs::Permissions::from_mode(0o755)).unwrap();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "one");
    let git = repo.git().await.with_env(
        "GIT_TEST_MAINT_SCHEDULER",
        format!("crontab:{}", crontab.display()),
    );

    start_schedule(&git, MaintenanceScheduler::Crontab)
        .await
        .unwrap();
    let written = std::fs::read_to_string(&table).unwrap();
    assert!(written.contains("maintenance run"), "{written}");
    let path = repo.path().to_str().unwrap().to_owned();
    assert_eq!(registered(&git).await.unwrap(), std::slice::from_ref(&path));
    stop_schedule(&git).await.unwrap();
    assert!(
        !std::fs::read_to_string(&table)
            .unwrap()
            .contains("maintenance run")
    );
    unregister(&git).await.unwrap();
    assert!(registered(&git).await.unwrap().is_empty());
    register(&git).await.unwrap();
    assert_eq!(registered(&git).await.unwrap(), std::slice::from_ref(&path));
    unregister(&git).await.unwrap();

    assert!(scalar_list(&git).await.unwrap().is_empty());
    match scalar_register(&git, false).await {
        Err(error) if error.is(GitErrorKind::Unsupported) => {
            eprintln!("skipped: {error}");
            return;
        }
        result => result.unwrap(),
    }
    assert_eq!(scalar_list(&git).await.unwrap(), [path]);
    scalar_unregister(&git).await.unwrap();
    assert!(scalar_list(&git).await.unwrap().is_empty());
}
