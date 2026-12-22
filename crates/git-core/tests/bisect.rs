#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind, RepoPath,
    bisect::{
        BisectOutcome, BisectStartOptions, BisectTerm, BisectVerdict, candidates, log, mark,
        replay, reset, run, start, state,
    },
    testkit::{Sandbox, TestRepo},
    validate::Revision,
};

fn revision(text: &str) -> Revision {
    Revision::new(text).unwrap()
}

/// Ten commits; `value` contains `broken` from the seventh on.
fn history(sandbox: &Sandbox) -> (TestRepo, Vec<String>) {
    let repo = sandbox.repo("repo");
    let commits = (1..=10)
        .map(|n| {
            let content = if n >= 7 { "broken" } else { "fine" };
            repo.write("dir é/n", n.to_string());
            repo.commit_file("value", content, &format!("c{n}"))
        })
        .collect();
    (repo, commits)
}

fn ends(commits: &[String]) -> BisectStartOptions {
    BisectStartOptions {
        bad: Some(revision(&commits[9])),
        good: vec![revision(&commits[0])],
        ..BisectStartOptions::default()
    }
}

#[tokio::test]
async fn guided_with_custom_terms_log_and_replay() {
    let sandbox = Sandbox::new();
    let (repo, commits) = history(&sandbox);
    let git = repo.git().await;
    assert_eq!(state(&git).await.unwrap(), None);
    assert_eq!(
        log(&git).await.unwrap_err().kind,
        GitErrorKind::NoOperationInProgress
    );

    let options = BisectStartOptions {
        bad_term: Some(BisectTerm::new("broken").unwrap()),
        good_term: Some(BisectTerm::new("fine").unwrap()),
        ..ends(&commits)
    };
    let mut found = start(&git, &options).await.unwrap();
    assert_eq!(found.terms.bad, "broken");
    assert_eq!(found.start.as_deref(), Some("main"));
    assert_eq!(found.remaining, Some(9));
    assert_eq!(found.bad.as_deref(), Some(commits[9].as_str()));
    assert_eq!(found.good, [commits[0].clone()]);
    assert_eq!(candidates(&git).await.unwrap().len(), 9);
    assert_eq!(
        start(&git, &options).await.unwrap_err().kind,
        GitErrorKind::OperationInProgress
    );

    found = mark(&git, BisectVerdict::Skip, &[]).await.unwrap();
    assert_eq!(found.skipped.len(), 1);
    for _ in 0..commits.len() {
        if found.outcome.is_some() {
            break;
        }
        let bad = repo.read("value") == b"broken";
        let verdict = if bad {
            BisectVerdict::Bad
        } else {
            BisectVerdict::Good
        };
        found = mark(&git, verdict, &[]).await.unwrap();
    }
    let expected = BisectOutcome::Found {
        commit: commits[6].clone(),
    };
    assert_eq!(found.outcome, Some(expected.clone()));
    assert_eq!(candidates(&git).await.unwrap(), [commits[6].clone()]);

    let saved = log(&git).await.unwrap();
    assert!(saved.contains("git bisect broken"), "{saved}");
    reset(&git, None).await.unwrap();
    assert_eq!(state(&git).await.unwrap(), None);
    assert_eq!(repo.rev("HEAD"), commits[9]);
    let replayed = replay(&git, &saved).await.unwrap();
    assert_eq!(replayed.outcome, Some(expected));
    reset(&git, Some(&revision(&commits[2]))).await.unwrap();
    assert_eq!(repo.rev("HEAD"), commits[2]);
}

#[tokio::test]
async fn run_a_command_from_a_detached_head() {
    let sandbox = Sandbox::new();
    let (repo, commits) = history(&sandbox);
    repo.run(&["switch", "--quiet", "--detach"]);
    let git = repo.git().await;
    start(&git, &ends(&commits)).await.unwrap();
    let mut lines = 0;
    let result = run(&git, "! grep -q broken value", |_| lines += 1)
        .await
        .unwrap();
    assert_eq!(
        result.state.outcome,
        Some(BisectOutcome::Found {
            commit: commits[6].clone()
        })
    );
    assert!(lines > 0 && result.output.contains(&commits[6]));
    assert_eq!(result.state.start.as_deref(), Some(commits[9].as_str()));
    reset(&git, None).await.unwrap();

    start(&git, &ends(&commits)).await.unwrap();
    assert!(run(&git, "exit 200", |_| {}).await.is_err());
    let result = run(&git, "exit 125", |_| {}).await.unwrap();
    let Some(BisectOutcome::Inconclusive { candidates }) = result.state.outcome else {
        panic!("{:?}", result.state);
    };
    assert!(candidates.contains(&commits[6]));
}

#[tokio::test]
async fn missing_ends_paths_and_no_checkout() {
    let sandbox = Sandbox::new();
    let empty = sandbox.repo("empty").git().await;
    let found = start(&empty, &BisectStartOptions::default()).await;
    // Git may or may not allow it without commits: never a parser error.
    if let Err(error) = found {
        assert_ne!(error.kind, GitErrorKind::Parse);
    }

    let (repo, commits) = history(&sandbox);
    let git = repo.git().await;
    let only_good = BisectStartOptions {
        good: vec![revision(&commits[0])],
        paths: vec![RepoPath::try_from("dir é/n").unwrap()],
        no_checkout: true,
        ..BisectStartOptions::default()
    };
    let found = start(&git, &only_good).await.unwrap();
    assert_eq!(found.paths, only_good.paths);
    assert_eq!((found.remaining, found.bad), (None, None));
    assert!(run(&git, "true", |_| {}).await.is_err());
    let found = mark(&git, BisectVerdict::Bad, &[revision(&commits[9])])
        .await
        .unwrap();
    assert!(found.no_checkout);
    assert_eq!(found.remaining, Some(9));
    assert_ne!(found.current.as_deref(), Some(commits[9].as_str()));
    assert_eq!(repo.rev("HEAD"), commits[9]);
    reset(&git, None).await.unwrap();
}

#[test]
fn terms_are_checked() {
    assert!(BisectTerm::new("slow").is_ok());
    for bad in ["", "-x", "reset", "two words"] {
        assert!(BisectTerm::new(bad).is_err(), "{bad}");
    }
}

#[tokio::test]
async fn changes_not_committed_are_set_aside_and_come_back() {
    let sandbox = Sandbox::new();
    let (repo, commits) = history(&sandbox);
    let git = repo.git().await;
    repo.write("dir é/n", "staged");
    repo.run(&["add", "--", "dir é/n"]);
    repo.write("value", "edited");

    let error = start(&git, &ends(&commits)).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::DirtyWorktree);
    assert_eq!(state(&git).await.unwrap(), None);
    assert_eq!(repo.read("value"), b"edited");

    let options = BisectStartOptions {
        set_aside: true,
        ..ends(&commits)
    };
    let found = start(&git, &options).await.unwrap();
    assert!(found.set_aside);
    assert_eq!(repo.read("value"), b"fine");

    let ended = reset(&git, None).await.unwrap();
    assert!(ended.restored && !ended.kept_in_stash);
    assert_eq!(repo.read("value"), b"edited");
    assert_eq!(repo.read("dir é/n"), b"staged");
    assert_eq!(
        repo.run(&["diff", "--cached", "--name-only", "-z"]),
        "dir é/n\0"
    );
    assert_eq!(repo.run(&["diff", "--name-only", "-z"]), "value\0");
    assert_eq!(repo.run(&["branch", "--show-current"]).trim(), "main");
    assert_eq!(repo.run(&["stash", "list"]).trim(), "");
}

#[tokio::test]
async fn an_ignored_file_that_old_versions_tracked_is_not_overwritten() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let first = repo.commit_file("local.conf", "from the repository", "c1");
    repo.commit_file("value", "a", "c2");
    repo.run(&["rm", "--quiet", "--", "local.conf"]);
    repo.commit_file(".gitignore", "local.conf\n", "c3");
    let last = repo.commit_file("value", "b", "c4");
    repo.write("local.conf", "only copy");
    let git = repo.git().await;

    let options = BisectStartOptions {
        bad: Some(revision(&last)),
        good: vec![revision(&first)],
        ..BisectStartOptions::default()
    };
    let error = start(&git, &options).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::DirtyWorktree);
    assert!(error.message.contains("local.conf"), "{}", error.message);
    assert_eq!(repo.read("local.conf"), b"only copy");
    assert_eq!(state(&git).await.unwrap(), None);
}
