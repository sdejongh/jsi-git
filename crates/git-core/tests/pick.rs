#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind,
    commit::{CommitOptions, MessageSource, commit, prepared_message},
    merge::{FavoredSide, StrategyOptions},
    outcome::{ContinueOptions, OperationOutcome, OperationResult, StopReason},
    pick::{
        CherryPickOptions, EmptyCommits, PickSource, RevertOptions, abort_pick, cherry_pick,
        continue_pick, quit_pick, revert, skip_pick,
    },
    repo::{OperationKind, operations},
    runner::Feature,
    testkit::{Sandbox, TestRepo},
    validate::{Revision, RevisionRange},
};

fn commits(names: &[&str]) -> PickSource {
    PickSource::Commits {
        revisions: names.iter().map(|n| Revision::new(*n).unwrap()).collect(),
    }
}

fn range(from: &str, to: &str) -> PickSource {
    PickSource::Range {
        range: RevisionRange {
            from: Revision::new(from).unwrap(),
            to: Revision::new(to).unwrap(),
            symmetric: false,
        },
    }
}

fn stop(result: &OperationResult) -> StopReason {
    match &result.outcome {
        OperationOutcome::Stopped { reason, .. } => *reason,
        other => panic!("not stopped: {other:?}\n{}", result.output),
    }
}

fn assert_completed(repo: &TestRepo, result: &OperationResult) {
    let head = repo.rev("HEAD");
    assert_eq!(result.outcome, OperationOutcome::Completed { head });
}

/// `main` has `base`, and `topic` adds `one`, `two` and `three`, in as many files.
fn topic(repo: &TestRepo) {
    repo.commit_file("base", "0", "base");
    repo.branch("topic");
    for name in ["one", "two", "three"] {
        repo.commit_file(name, name, name);
    }
    repo.switch("main");
    repo.commit_file("ours", "0", "ours");
}

/// `topic` changes the same line in each commit, and so does `main`.
fn conflicting(repo: &TestRepo) {
    repo.commit_file("file", "0\n", "base");
    repo.branch("topic");
    repo.commit_file("file", "1\n", "one\n\n#1");
    repo.commit_file("file", "2\n", "two");
    repo.commit_file("other", "x", "three");
    repo.switch("main");
    repo.commit_file("file", "main\n", "ours");
}

fn resolve(repo: &TestRepo, content: &str) {
    repo.write("file", content);
    repo.stage_all();
}

#[tokio::test]
async fn picking_without_conflicts() {
    let sandbox = Sandbox::new();
    sandbox.set_global_config("commit.cleanup", "strip");
    let repo = sandbox.repo("repo");
    topic(&repo);
    let git = repo.git().await.with_env("GIT_EDITOR", "false");
    let default = CherryPickOptions::default();

    let result = cherry_pick(&git, &commits(&["topic", "topic~2"]), &default)
        .await
        .unwrap();
    assert_completed(&repo, &result);
    assert_eq!(repo.subjects("HEAD~2..HEAD"), ["three", "one"]);

    repo.run(&["reset", "-q", "--hard", "HEAD~2"]);
    let options = CherryPickOptions {
        record_origin: true,
        signoff: true,
        ..default.clone()
    };
    cherry_pick(&git, &range("main", "topic"), &options)
        .await
        .unwrap();
    assert_eq!(repo.subjects("HEAD~3..HEAD"), ["one", "two", "three"]);
    assert_eq!(
        repo.message("HEAD"),
        format!(
            "three\n\n(cherry picked from commit {})\n\
             Signed-off-by: Test User <test@example.com>",
            repo.rev("topic")
        )
    );

    repo.run(&["reset", "-q", "--hard", "HEAD~3"]);
    let options = CherryPickOptions {
        message: Some("Mine é \"q\"\n\n# kept".to_owned()),
        ..default.clone()
    };
    cherry_pick(&git, &commits(&["topic"]), &options)
        .await
        .unwrap();
    assert_eq!(repo.message("HEAD"), "Mine é \"q\"\n\n# kept");
    let error = cherry_pick(&git, &commits(&["topic", "topic~1"]), &options)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::InvalidInput);

    repo.run(&["reset", "-q", "--hard", "HEAD~1"]);
    let options = CherryPickOptions {
        no_commit: true,
        ..default.clone()
    };
    let result = cherry_pick(&git, &commits(&["topic"]), &options)
        .await
        .unwrap();
    assert_eq!(result.outcome, OperationOutcome::ReadyToCommit);
    let prepared = prepared_message(&git).await.unwrap().unwrap();
    assert_eq!(prepared.message, "three");
    assert_eq!(prepared.source, MessageSource::NotCommitted);
    commit(&git, &CommitOptions::default()).await.unwrap();
    assert_eq!(repo.subjects("HEAD~1..HEAD"), ["three"]);

    let error = cherry_pick(&git, &commits(&["nope"]), &default)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::RevisionNotFound);
    assert!(cherry_pick(&git, &commits(&[]), &default).await.is_err());
}

#[tokio::test]
async fn stopping_in_a_series() {
    let sandbox = Sandbox::new();
    sandbox.set_global_config("commit.cleanup", "strip");
    sandbox.set_global_config("core.commentChar", ";");
    let repo = sandbox.repo("repo");
    conflicting(&repo);
    let git = repo.git().await;
    let head = repo.rev("HEAD");
    let source = range("main", "topic");
    let default = CherryPickOptions::default();
    let none = ContinueOptions::default();

    let result = cherry_pick(&git, &source, &default).await.unwrap();
    assert_eq!(stop(&result), StopReason::Conflicts);
    let OperationOutcome::Stopped { commit, .. } = &result.outcome else {
        unreachable!()
    };
    assert_eq!(commit.as_ref(), Some(&repo.rev("topic~2")));
    assert_eq!(
        operations(&git).await.unwrap()[0].kind,
        OperationKind::CherryPick
    );
    let error = continue_pick(&git, &none).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::UnmergedFiles);
    let error = cherry_pick(&git, &source, &default).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::OperationInProgress);

    resolve(&repo, "1\n");
    repo.hook("commit-msg", "echo no; exit 1");
    let error = continue_pick(&git, &none).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::HookFailed);
    let result = continue_pick(
        &git,
        &ContinueOptions {
            no_verify: true,
            ..none.clone()
        },
    )
    .await
    .unwrap();
    // The conflict of the first commit was resolved like the original: the rest applies.
    assert_completed(&repo, &result);
    assert_eq!(repo.subjects("HEAD~3..HEAD"), ["one", "two", "three"]);
    assert_eq!(repo.message("HEAD~2"), "one\n\n#1");
    repo.hook("commit-msg", "");

    // Another resolution makes the second commit conflict too: skip it.
    repo.run(&["reset", "-q", "--hard", &head]);
    cherry_pick(&git, &source, &default).await.unwrap();
    resolve(&repo, "main and 1\n");
    let message = ContinueOptions {
        message: Some("ONE".to_owned()),
        ..none.clone()
    };
    let result = continue_pick(&git, &message).await.unwrap();
    assert_eq!(stop(&result), StopReason::Conflicts);
    let result = skip_pick(&git).await.unwrap();
    assert_completed(&repo, &result);
    assert_eq!(repo.subjects("HEAD~2..HEAD"), ["ONE", "three"]);

    repo.run(&["reset", "-q", "--hard", &head]);
    cherry_pick(&git, &source, &default).await.unwrap();
    resolve(&repo, "main and 1\n");
    continue_pick(&git, &none).await.unwrap();
    abort_pick(&git).await.unwrap();
    assert_eq!(repo.rev("HEAD"), head);

    cherry_pick(&git, &source, &default).await.unwrap();
    resolve(&repo, "main and 1\n");
    continue_pick(&git, &none).await.unwrap();
    quit_pick(&git).await.unwrap();
    assert_eq!(repo.subjects("HEAD~1..HEAD"), ["one"]);
    for error in [
        continue_pick(&git, &none).await.unwrap_err(),
        skip_pick(&git).await.unwrap_err(),
        abort_pick(&git).await.unwrap_err(),
        quit_pick(&git).await.unwrap_err(),
    ] {
        assert_eq!(error.kind, GitErrorKind::NoOperationInProgress);
    }
}

#[tokio::test]
async fn single_conflict_keeps_the_given_message() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    conflicting(&repo);
    let git = repo.git().await;
    let options = CherryPickOptions {
        message: Some("Mine\n\n#x".to_owned()),
        ..CherryPickOptions::default()
    };
    repo.run(&["commit", "-q", "--amend", "--no-edit"]);
    let result = cherry_pick(&git, &commits(&["topic~2"]), &options)
        .await
        .unwrap();
    assert_eq!(stop(&result), StopReason::Conflicts);
    let prepared = prepared_message(&git).await.unwrap().unwrap();
    assert_eq!(prepared.message, "Mine\n\n#x");
    assert_eq!(prepared.source, MessageSource::CherryPick);
    resolve(&repo, "both\n");
    let result = continue_pick(&git, &ContinueOptions::default())
        .await
        .unwrap();
    assert_completed(&repo, &result);
    assert_eq!(repo.message("HEAD"), "Mine\n\n#x");
}

#[tokio::test]
async fn commits_without_effect() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    topic(&repo);
    repo.run(&["cherry-pick", "topic~1"]);
    let git = repo.git().await;
    let head = repo.rev("HEAD");
    let source = range("topic~3", "topic");
    let with = |empty| CherryPickOptions {
        empty,
        ..CherryPickOptions::default()
    };
    let result = cherry_pick(&git, &source, &with(EmptyCommits::Stop))
        .await
        .unwrap();
    assert_eq!(stop(&result), StopReason::EmptyCommit);
    let error = continue_pick(&git, &ContinueOptions::default())
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::NothingToCommit);
    let options = ContinueOptions {
        allow_empty: true,
        ..ContinueOptions::default()
    };
    let result = continue_pick(&git, &options).await.unwrap();
    assert_completed(&repo, &result);
    assert_eq!(repo.subjects("HEAD~3..HEAD"), ["one", "two", "three"]);

    repo.run(&["reset", "-q", "--hard", &head]);
    cherry_pick(&git, &source, &with(EmptyCommits::Keep))
        .await
        .unwrap();
    assert_eq!(repo.subjects("HEAD~3..HEAD"), ["one", "two", "three"]);
    repo.run(&["reset", "-q", "--hard", &head]);
    let result = cherry_pick(&git, &source, &with(EmptyCommits::Skip)).await;
    if git.supports(Feature::CherryPickEmpty) {
        result.unwrap();
        assert_eq!(repo.subjects("HEAD~2..HEAD"), ["one", "three"]);
    } else {
        assert_eq!(result.unwrap_err().kind, GitErrorKind::Unsupported);
    }
}

#[tokio::test]
async fn merges_need_a_mainline() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    topic(&repo);
    let merge = repo.merge(&["topic"]);
    repo.run(&["switch", "-q", "-c", "other", "HEAD~1"]);
    let git = repo.git().await;
    let default = CherryPickOptions::default();
    let error = cherry_pick(&git, &commits(&[&merge]), &default)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::MainlineRequired);
    let options = CherryPickOptions {
        mainline: Some(1),
        ..default
    };
    cherry_pick(&git, &commits(&[&merge]), &options)
        .await
        .unwrap();
    assert!(repo.exists("three") && repo.exists("one"));

    repo.switch("main");
    let error = revert(&git, &commits(&["HEAD"]), &RevertOptions::default())
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::MainlineRequired);
    let options = RevertOptions {
        mainline: Some(1),
        ..RevertOptions::default()
    };
    revert(&git, &commits(&["HEAD"]), &options).await.unwrap();
    assert!(!repo.exists("three"));
}

#[tokio::test]
async fn reverting() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    topic(&repo);
    repo.switch("topic");
    let git = repo.git().await.with_env("GIT_EDITOR", "false");
    let default = RevertOptions::default();
    let result = revert(&git, &range("topic~2", "topic"), &default)
        .await
        .unwrap();
    assert_completed(&repo, &result);
    assert_eq!(
        repo.subjects("HEAD~2..HEAD"),
        ["Revert \"three\"", "Revert \"two\""]
    );
    let options = RevertOptions {
        message: Some("Undo é\n\n#1".to_owned()),
        ..default.clone()
    };
    revert(&git, &commits(&["HEAD~4"]), &options).await.unwrap();
    assert_eq!(repo.message("HEAD"), "Undo é\n\n#1");
    let options = RevertOptions {
        no_commit: true,
        ..default.clone()
    };
    let result = revert(&git, &commits(&["HEAD"]), &options).await.unwrap();
    assert_eq!(result.outcome, OperationOutcome::ReadyToCommit);
    repo.run(&["reset", "-q", "--hard"]);

    let repo = sandbox.repo("conflicts");
    conflicting(&repo);
    repo.switch("topic");
    let git = repo.git().await;
    let result = revert(&git, &commits(&["HEAD~2"]), &default).await.unwrap();
    assert_eq!(stop(&result), StopReason::Conflicts);
    assert_eq!(
        operations(&git).await.unwrap()[0].kind,
        OperationKind::Revert
    );
    resolve(&repo, "reverted\n");
    let result = continue_pick(&git, &ContinueOptions::default())
        .await
        .unwrap();
    assert_completed(&repo, &result);
    assert!(
        repo.message("HEAD")
            .starts_with("Revert \"one\"\n\nThis reverts commit")
    );
    assert!(!repo.message("HEAD").contains("Conflicts"));

    let options = RevertOptions {
        strategy: StrategyOptions {
            favor: Some(FavoredSide::Theirs),
            ..StrategyOptions::default()
        },
        ..default
    };
    let result = revert(&git, &commits(&["HEAD~3"]), &options).await.unwrap();
    assert_completed(&repo, &result);
}

#[tokio::test]
async fn modified_files_in_the_way() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    conflicting(&repo);
    let git = repo.git().await;
    repo.write("file", "dirty");
    let default = CherryPickOptions::default();
    for source in [commits(&["topic~2"]), range("main", "topic")] {
        let error = cherry_pick(&git, &source, &default).await.unwrap_err();
        assert_eq!(error.kind, GitErrorKind::DirtyWorktree);
        assert!(operations(&git).await.unwrap().is_empty());
        assert_eq!(repo.read("file"), b"dirty");
    }

    // In the middle of a series, what is done remains.
    repo.run(&["reset", "-q", "--hard"]);
    repo.write("other", "untracked");
    let options = CherryPickOptions {
        strategy: StrategyOptions {
            favor: Some(FavoredSide::Theirs),
            ..StrategyOptions::default()
        },
        ..default
    };
    let result = cherry_pick(&git, &range("main", "topic"), &options)
        .await
        .unwrap();
    assert_eq!(stop(&result), StopReason::Blocked);
    repo.delete("other");
    let result = continue_pick(&git, &ContinueOptions::default())
        .await
        .unwrap();
    assert_completed(&repo, &result);
    assert_eq!(repo.subjects("HEAD~3..HEAD"), ["one", "two", "three"]);
}
