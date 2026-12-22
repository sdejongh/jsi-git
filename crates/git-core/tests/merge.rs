#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind,
    commit::{CommitOptions, MessageSource, commit, prepared_message},
    merge::{
        FastForward, FavoredSide, MergeOptions, MergeRelation, MergeStrategy, StrategyOptions,
        abort_merge, continue_merge, default_message, merge, preview, quit_merge,
    },
    outcome::{ContinueOptions, OperationOutcome, StopReason},
    runner::Feature,
    status::ConflictKind,
    testkit::{Sandbox, TestRepo},
    validate::{BranchName, Revision},
};

fn revs(names: &[&str]) -> Vec<Revision> {
    names.iter().map(|n| Revision::new(*n).unwrap()).collect()
}

fn completed(repo: &TestRepo) -> OperationOutcome {
    OperationOutcome::Completed {
        head: repo.rev("HEAD"),
    }
}

/// `main` and `side` change different files.
fn compatible(repo: &TestRepo) {
    repo.commit_file("a", "1", "base");
    repo.branch("side");
    repo.commit_file("b", "1", "side change");
    repo.switch("main");
}

#[tokio::test]
async fn all_ways_to_end() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await.with_env("GIT_EDITOR", "false");
    compatible(&repo);
    let default = MergeOptions::default();

    let result = merge(&git, &revs(&["side"]), &default).await.unwrap();
    assert_eq!(result.outcome, completed(&repo));
    assert_eq!(repo.rev("HEAD"), repo.rev("side"));
    let result = merge(&git, &revs(&["side"]), &default).await.unwrap();
    assert_eq!(result.outcome, OperationOutcome::UpToDate);

    repo.run(&["reset", "-q", "--hard", "HEAD~1"]);
    let options = MergeOptions {
        fast_forward: Some(FastForward::Never),
        message: Some("Merge é\n\n# kept\n".to_owned()),
        ..default.clone()
    };
    let branch: Revision = BranchName::new("side").unwrap().into();
    merge(&git, std::slice::from_ref(&branch), &options)
        .await
        .unwrap();
    assert_eq!(repo.message("HEAD"), "Merge é\n\n# kept");
    assert_eq!(repo.run(&["rev-list", "--count", "HEAD"]), "3\n");

    // The proposed message has the short name of the branch.
    repo.run(&["reset", "-q", "--hard", "HEAD~1"]);
    let options = MergeOptions {
        fast_forward: Some(FastForward::Never),
        ..default.clone()
    };
    merge(&git, &[branch], &options).await.unwrap();
    assert_eq!(repo.message("HEAD"), "Merge branch 'side'");

    repo.run(&["reset", "-q", "--hard", "HEAD~1"]);
    let options = MergeOptions {
        fast_forward: Some(FastForward::Never),
        no_commit: true,
        ..default.clone()
    };
    let result = merge(&git, &revs(&["side"]), &options).await.unwrap();
    assert_eq!(result.outcome, OperationOutcome::ReadyToCommit);
    let error = merge(&git, &revs(&["side"]), &options).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::OperationInProgress);
    quit_merge(&git).await.unwrap();
    assert_eq!(repo.staged("b"), "1");
    assert_eq!(
        abort_merge(&git).await.unwrap_err().kind,
        GitErrorKind::NoOperationInProgress
    );

    repo.run(&["reset", "-q", "--hard"]);
    let options = MergeOptions {
        squash: true,
        ..default.clone()
    };
    let result = merge(&git, &revs(&["side"]), &options).await.unwrap();
    assert_eq!(result.outcome, OperationOutcome::ReadyToCommit);
    let prepared = prepared_message(&git).await.unwrap().unwrap();
    assert_eq!(prepared.source, MessageSource::Squash);
    assert!(prepared.message.contains("side change"));
    commit(&git, &CommitOptions::default()).await.unwrap();
    assert_eq!(
        repo.run(&["rev-list", "--merges", "--count", "HEAD"]),
        "0\n"
    );

    let options = MergeOptions {
        fast_forward: Some(FastForward::Only),
        ..default
    };
    let error = merge(&git, &revs(&["side"]), &options).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::NonFastForward);
    let error = merge(&git, &revs(&["nope"]), &options).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::RevisionNotFound);
    assert!(merge(&git, &[], &options).await.is_err());
}

#[tokio::test]
async fn hostile_merge_options() {
    let sandbox = Sandbox::new();
    for (key, value) in [
        ("branch.main.mergeOptions", "--no-commit --squash --edit"),
        ("merge.ff", "only"),
        ("commit.cleanup", "scissors"),
        ("merge.conflictStyle", "diff3"),
    ] {
        sandbox.set_global_config(key, value);
    }
    let repo = sandbox.repo("repo");
    compatible(&repo);
    repo.commit_file("c", "1", "ours");
    let git = repo.git().await;
    let options = MergeOptions {
        fast_forward: Some(FastForward::Allow),
        ..MergeOptions::default()
    };
    let result = merge(&git, &revs(&["side"]), &options).await.unwrap();
    assert_eq!(result.outcome, completed(&repo));
    assert_eq!(repo.message("HEAD"), "Merge branch 'side'");
}

#[tokio::test]
async fn conflicts_are_a_result() {
    let sandbox = Sandbox::new();
    sandbox.set_global_config("commit.cleanup", "scissors");
    let repo = sandbox.repo("repo");
    repo.diverge();
    let git = repo.git().await;
    let head = repo.rev("HEAD");
    let options = MergeOptions {
        message: Some("Mine\n\n#1".to_owned()),
        ..MergeOptions::default()
    };
    let theirs = revs(&["theirs"]);
    let result = merge(&git, &theirs, &options).await.unwrap();
    let OperationOutcome::Stopped {
        reason, conflicts, ..
    } = result.outcome
    else {
        panic!("{result:?}");
    };
    assert_eq!(reason, StopReason::Conflicts);
    assert_eq!(conflicts.len(), 1);
    assert!(result.output.contains("CONFLICT (content)"));

    let none = ContinueOptions::default();
    let error = continue_merge(&git, &none).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::UnmergedFiles);
    repo.write("file.txt", "both\n");
    repo.stage_all();
    repo.hook("pre-commit", "echo no; exit 1");
    let error = continue_merge(&git, &none).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::HookFailed);
    let options = ContinueOptions {
        no_verify: true,
        ..none.clone()
    };
    let result = continue_merge(&git, &options).await.unwrap();
    assert_eq!(result.outcome, completed(&repo));
    assert_eq!(repo.message("HEAD"), "Mine\n\n#1");

    repo.run(&["reset", "-q", "--hard", &head]);
    merge(&git, &theirs, &MergeOptions::default())
        .await
        .unwrap();
    abort_merge(&git).await.unwrap();
    assert_eq!(repo.read("file.txt"), b"first\nmain side\nlast\n");
    let error = continue_merge(&git, &none).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::NoOperationInProgress);

    // A squash leaves no merge in progress, but the conflicts are there.
    let squash = MergeOptions {
        squash: true,
        ..MergeOptions::default()
    };
    let result = merge(&git, &theirs, &squash).await.unwrap();
    assert!(matches!(
        result.outcome,
        OperationOutcome::Stopped {
            reason: StopReason::Conflicts,
            ..
        }
    ));
    let error = merge(&git, &theirs, &squash).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::UnmergedFiles);
    let prepared = prepared_message(&git).await.unwrap().unwrap();
    assert!(!prepared.message.contains("Conflicts"), "{prepared:?}");
    repo.run(&["reset", "-q", "--hard"]);

    let options = MergeOptions {
        strategy: StrategyOptions {
            favor: Some(FavoredSide::Theirs),
            rename_threshold: Some(60),
            ..StrategyOptions::default()
        },
        ..MergeOptions::default()
    };
    merge(&git, &theirs, &options).await.unwrap();
    assert_eq!(repo.read("file.txt"), b"first\nother side\nlast\n");
}

#[tokio::test]
async fn a_hook_can_refuse_the_merge_commit() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    compatible(&repo);
    repo.commit_file("c", "1", "ours");
    repo.hook("commit-msg", "echo not today; exit 1");
    let git = repo.git().await;
    let result = merge(&git, &revs(&["side"]), &MergeOptions::default())
        .await
        .unwrap();
    assert!(result.output.contains("not today"));
    assert!(matches!(
        result.outcome,
        OperationOutcome::Stopped {
            reason: StopReason::CommitRefused,
            ..
        }
    ));
}

#[tokio::test]
async fn uncommitted_changes() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.diverge();
    repo.run(&["reset", "-q", "--hard", "HEAD~1"]);
    repo.write("file.txt", "dirty\nbase\nlast\n");
    let git = repo.git().await;
    let theirs = revs(&["theirs"]);
    let error = merge(&git, &theirs, &MergeOptions::default())
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::DirtyWorktree);
    let options = MergeOptions {
        autostash: Some(true),
        ..MergeOptions::default()
    };
    let result = merge(&git, &theirs, &options).await.unwrap();
    assert!(result.autostash_conflict, "{result:?}");
    assert_eq!(repo.run(&["stash", "list"]).lines().count(), 1);
    // The merge itself is over.
    let head = repo.rev("theirs");
    assert_eq!(result.outcome, OperationOutcome::Completed { head });

    // Changes that go back without conflict, next to a stash of the user.
    repo.run(&["reset", "-q", "--hard", "HEAD~1"]);
    repo.write("file.txt", "first\nbase\nlast\nmine\n");
    let result = merge(&git, &theirs, &options).await.unwrap();
    assert!(!result.autostash_conflict, "{result:?}");
    assert_eq!(repo.run(&["stash", "list"]).lines().count(), 1);
}

/// The changes only come back once the conflicts of the merge are resolved.
#[tokio::test]
async fn uncommitted_changes_around_a_conflict() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("mine", "1\n", "root");
    repo.diverge();
    let git = repo.git().await;
    let options = MergeOptions {
        autostash: Some(true),
        ..MergeOptions::default()
    };
    for has_conflict in [false, true] {
        repo.write("mine", "2\n");
        let result = merge(&git, &revs(&["theirs"]), &options).await.unwrap();
        assert!(!result.autostash_conflict, "{result:?}");
        assert!(matches!(result.outcome, OperationOutcome::Stopped { .. }));
        repo.write("file.txt", "resolved\n");
        if has_conflict {
            repo.write("mine", "3\n");
        }
        repo.stage_all();
        let result = continue_merge(&git, &ContinueOptions::default())
            .await
            .unwrap();
        assert_eq!(result.autostash_conflict, has_conflict, "{result:?}");
        let stashes = repo.run(&["stash", "list"]).lines().count();
        assert_eq!(stashes, usize::from(has_conflict));
        repo.run(&["reset", "-q", "--hard", "HEAD~1"]);
    }
}

#[tokio::test]
async fn several_branches() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    compatible(&repo);
    repo.branch("other");
    repo.commit_file("c", "1", "other change");
    repo.switch("main");
    let git = repo.git().await;
    let both = revs(&["side", "other"]);
    let expected = preview(&git, &both, &StrategyOptions::default())
        .await
        .unwrap();
    assert_eq!(expected.relation, MergeRelation::Diverged);
    assert_eq!(expected.conflicting_revision, None);
    let result = merge(&git, &both, &MergeOptions::default()).await.unwrap();
    assert_eq!(result.outcome, completed(&repo));
    assert_eq!(repo.message("HEAD"), "Merge branches 'side' and 'other'");
    assert_eq!(
        repo.rev("HEAD^{tree}"),
        repo.rev(&format!("{}^{{tree}}", expected.result))
    );

    repo.run(&["reset", "-q", "--hard", "HEAD~1"]);
    repo.commit_file("c", "conflict", "ours");
    let expected = preview(&git, &both, &StrategyOptions::default())
        .await
        .unwrap();
    assert_eq!(expected.conflicting_revision, Some(1));
    let result = merge(&git, &both, &MergeOptions::default()).await;
    match result {
        Err(error) => assert_eq!(error.kind, GitErrorKind::Conflict),
        Ok(result) => assert!(matches!(result.outcome, OperationOutcome::Stopped { .. })),
    }
}

#[tokio::test]
async fn preview_changes_nothing() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("text", "1\n", "base");
    repo.commit_file("gone é", "1\n", "gone");
    repo.commit_file("old name", "1\n2\n3\n", "renamed");
    repo.branch("side");
    repo.write("text", "side\n");
    repo.write("gone é", "side\n");
    repo.run(&["mv", "old name", "their name"]);
    repo.commit_all("side");
    repo.switch("main");
    let git = repo.git().await;
    let side = revs(&["side"]);
    let ahead = preview(&git, &side, &StrategyOptions::default())
        .await
        .unwrap();
    assert_eq!(ahead.relation, MergeRelation::FastForward);
    assert_eq!(ahead.result, repo.rev("side"));
    let same = preview(&git, &revs(&["main"]), &StrategyOptions::default())
        .await
        .unwrap();
    assert_eq!(same.relation, MergeRelation::UpToDate);

    repo.write("text", "main\n");
    repo.delete("gone é");
    repo.run(&["mv", "old name", "our name"]);
    repo.commit_all("main");
    repo.write("text", "not committed");
    let head = repo.rev("HEAD");
    let expected = preview(&git, &side, &StrategyOptions::default())
        .await
        .unwrap();
    assert_eq!(expected.relation, MergeRelation::Diverged);
    let summary: Vec<_> = expected
        .conflicts
        .iter()
        .map(|c| (c.path.display(), c.kind, c.cause.clone().unwrap()))
        .collect();
    let rename = || "rename/rename".to_owned();
    assert_eq!(
        summary,
        [
            (
                "gone é".to_owned(),
                ConflictKind::DeletedByUs,
                "modify/delete".to_owned()
            ),
            ("old name".to_owned(), ConflictKind::BothDeleted, rename()),
            ("our name".to_owned(), ConflictKind::AddedByUs, rename()),
            (
                "text".to_owned(),
                ConflictKind::BothModified,
                "contents".to_owned()
            ),
            ("their name".to_owned(), ConflictKind::AddedByThem, rename()),
        ]
    );
    let related: Vec<_> = expected.conflicts[1]
        .related
        .iter()
        .map(|p| p.display())
        .collect();
    assert_eq!(related, ["our name", "their name"]);
    assert_eq!(repo.read("text"), b"not committed");
    assert_eq!(repo.rev("HEAD"), head);

    let ours = StrategyOptions {
        favor: Some(FavoredSide::Ours),
        ..StrategyOptions::default()
    };
    if git.supports(Feature::MergeTreeOptions) {
        let expected = preview(&git, &side, &ours).await.unwrap();
        assert_eq!(expected.conflicts.len(), 4);
    }
}

#[tokio::test]
async fn unrelated_histories() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "main");
    repo.run(&["switch", "-q", "--orphan", "other"]);
    repo.commit_file("b", "1", "other");
    repo.switch("main");
    let git = repo.git().await;
    let other = revs(&["other"]);
    let expected = preview(&git, &other, &StrategyOptions::default())
        .await
        .unwrap();
    assert_eq!(expected.relation, MergeRelation::Unrelated);
    let error = merge(&git, &other, &MergeOptions::default())
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::UnrelatedHistories);
    let options = MergeOptions {
        allow_unrelated_histories: true,
        strategy: StrategyOptions {
            strategy: Some(MergeStrategy::Ours),
            ..StrategyOptions::default()
        },
        ..MergeOptions::default()
    };
    merge(&git, &other, &options).await.unwrap();
    assert!(!repo.exists("b"));
}

#[tokio::test]
async fn proposed_message() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    compatible(&repo);
    let git = repo.git().await;
    let branch: Revision = BranchName::new("side").unwrap().into();
    let into = BranchName::new("develop").unwrap();
    assert_eq!(
        default_message(&git, std::slice::from_ref(&branch), None)
            .await
            .unwrap(),
        "Merge branch 'side'"
    );
    assert_eq!(
        default_message(&git, &[branch], Some(&into)).await.unwrap(),
        "Merge branch 'side' into develop"
    );
}
