#![allow(clippy::unwrap_used)]

use git_core::{
    Git, GitErrorKind,
    commit::{CommitOptions, commit},
    outcome::{ContinueOptions, OperationOutcome, OperationResult, StopReason},
    pick::EmptyCommits,
    rebase::{
        RangeDiffStatus, RebaseLabel, RebaseOptions, RebasePlan, RebaseStep, RebaseTarget,
        abort_rebase, continue_rebase, edit_todo, plan, quit_rebase, range_diff, rebase,
        skip_rebase, start, state,
    },
    testkit::{Sandbox, TestRepo},
    validate::{BranchName, CommitId, FullRefName, Revision, RevisionRange},
};

fn id(oid: &str) -> CommitId {
    CommitId::new(oid).unwrap()
}

fn pick(oid: &str) -> RebaseStep {
    RebaseStep::Pick { commit: id(oid) }
}

fn upstream(name: &str) -> RebaseTarget {
    RebaseTarget {
        upstream: Some(Revision::new(name).unwrap()),
        ..RebaseTarget::default()
    }
}

/// An editor of the host that would break everything if it was used.
async fn git(repo: &TestRepo) -> Git {
    let git = repo.git().await;
    git.with_env("GIT_EDITOR", "false")
        .with_env("GIT_SEQUENCE_EDITOR", "false")
}

/// Settings of the user that change what a rebase does.
fn hostile(sandbox: &Sandbox) {
    for (key, value) in [
        ("rebase.autoSquash", "true"),
        ("rebase.updateRefs", "true"),
        ("rebase.rebaseMerges", "true"),
        ("rebase.missingCommitsCheck", "error"),
        ("rebase.abbreviateCommands", "true"),
        ("rebase.instructionFormat", "%an%n%s"),
        ("rebase.backend", "apply"),
        ("rebase.stat", "true"),
        ("sequence.editor", "false"),
        ("commit.cleanup", "strip"),
        ("commit.verbose", "true"),
        ("core.commentChar", ";"),
        ("core.abbrev", "5"),
        ("i18n.commitEncoding", "ISO-8859-1"),
        ("merge.conflictStyle", "zdiff3"),
        ("log.showSignature", "true"),
    ] {
        sandbox.set_global_config(key, value);
    }
}

/// Independent commits `names` after a commit `base`, and their ids.
fn series(repo: &TestRepo, names: &[&str]) -> Vec<String> {
    repo.commit_file("base", "0", "base");
    names
        .iter()
        .map(|name| repo.commit_file(name, *name, name))
        .collect()
}

async fn execute(
    git: &Git,
    target: &RebaseTarget,
    options: &RebaseOptions,
    steps: &[RebaseStep],
) -> OperationResult {
    let plan = plan(git, target, options).await.unwrap();
    start(git, target, options, &plan.head, steps)
        .await
        .unwrap()
}

fn stop(result: &OperationResult) -> StopReason {
    match &result.outcome {
        OperationOutcome::Stopped { reason, .. } => *reason,
        other => panic!("not stopped: {other:?}\n{}", result.output),
    }
}

fn assert_completed(repo: &TestRepo, result: &OperationResult) {
    let head = repo.rev("HEAD");
    assert_eq!(
        result.outcome,
        OperationOutcome::Completed { head },
        "{}",
        result.output
    );
}

#[tokio::test]
async fn plain() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    series(&repo, &["a"]);
    repo.branch("topic");
    repo.commit_file("b", "b", "b");
    repo.switch("main");
    repo.commit_file("c", "c", "c");
    let git = git(&repo).await;
    let target = RebaseTarget {
        branch: Some(BranchName::new("topic").unwrap()),
        ..upstream("main")
    };
    let options = RebaseOptions::default();
    let result = rebase(&git, &target, &options).await.unwrap();
    assert_completed(&repo, &result);
    assert_eq!(repo.subjects("topic"), ["base", "a", "c", "b"]);
    let result = rebase(&git, &target, &options).await.unwrap();
    assert_eq!(result.outcome, OperationOutcome::UpToDate);

    let onto = RebaseTarget {
        onto: Some(Revision::new("main~2").unwrap()),
        ..upstream("main")
    };
    rebase(&git, &onto, &options).await.unwrap();
    assert_eq!(repo.subjects("topic"), ["base", "b"]);

    repo.write("base", "dirty");
    let error = rebase(&git, &upstream("main"), &options).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::DirtyWorktree);
    let autostash = RebaseOptions {
        autostash: Some(true),
        exec: vec!["git rev-parse HEAD >>.git/seen".to_owned()],
        ..options.clone()
    };
    let result = rebase(&git, &upstream("main"), &autostash).await.unwrap();
    assert_completed(&repo, &result);
    assert_eq!(repo.read("base"), b"dirty");
    assert_eq!(
        repo.read(".git/seen"),
        format!("{}\n", repo.rev("HEAD")).as_bytes()
    );
    assert_eq!(state(&git).await.unwrap(), None);
}

#[tokio::test]
async fn uncommitted_changes_that_conflict() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1\n", "root");
    repo.branch("topic");
    repo.commit_file("b", "1\n", "b");
    repo.switch("main");
    repo.commit_file("a", "2\n", "a");
    let git = repo.git().await;
    // With commits to apply, then with none: the branch only moves forward.
    for (upstream_name, branch) in [("main", "topic"), ("topic", "main")] {
        repo.switch(branch);
        repo.write("a", "mine\n");
        let options = RebaseOptions {
            autostash: Some(true),
            ..RebaseOptions::default()
        };
        let before = repo.rev("HEAD");
        let result = rebase(&git, &upstream(upstream_name), &options)
            .await
            .unwrap();
        let head = repo.rev("HEAD");
        assert_ne!(head, before);
        assert_eq!(result.outcome, OperationOutcome::Completed { head });
        // Both branches changed `a` the first time only.
        assert_eq!(result.autostash_conflict, branch == "topic", "{result:?}");
        assert_eq!(repo.run(&["stash", "list"]).lines().count(), 1);
        repo.run(&["reset", "-q", "--hard"]);
    }
}

#[tokio::test]
async fn plan_reads_without_touching() {
    let sandbox = Sandbox::new();
    hostile(&sandbox);
    let repo = sandbox.repo("repo é");
    let commits = series(&repo, &["a", "b"]);
    let fix = repo.commit_file("a", "2", "fixup! a");
    repo.run(&["branch", "other", &commits[0]]);
    repo.write("base", "dirty");
    repo.write("untracked", "x");
    repo.hook("pre-rebase", "exit 1");
    repo.hook("post-checkout", "touch ran");
    let git = git(&repo).await;
    let before = repo.run(&["status", "--porcelain=v2", "--branch"]);

    let plain = RebaseOptions {
        autosquash: Some(false),
        update_refs: Some(false),
        rebase_merges: Some(false),
        ..RebaseOptions::default()
    };
    let RebasePlan {
        head,
        steps,
        commits: detail,
    } = plan(&git, &upstream("HEAD~3"), &plain).await.unwrap();
    assert_eq!(head, fix);
    assert_eq!(steps, [pick(&commits[0]), pick(&commits[1]), pick(&fix)]);
    let messages: Vec<_> = detail.iter().map(|c| c.message.as_str()).collect();
    assert_eq!(messages, ["a", "b", "fixup! a"]);

    // As configured
    let steps = plan(&git, &upstream("HEAD~3"), &RebaseOptions::default())
        .await
        .unwrap()
        .steps;
    let label = |name: &str| RebaseLabel::new(name).unwrap();
    let mut expected = vec![
        RebaseStep::Label {
            name: label("onto"),
        },
        RebaseStep::Reset {
            target: label("onto"),
        },
        pick(&commits[0]),
        RebaseStep::Fixup {
            commit: id(&fix),
            use_message: false,
        },
        RebaseStep::UpdateRef {
            name: FullRefName::new("refs/heads/other").unwrap(),
        },
        pick(&commits[1]),
    ];
    if !git.version().at_least(2, 41) {
        expected.drain(..2); // `rebase.rebaseMerges` did not exist.
    }
    assert_eq!(steps, expected);

    // From the first commit, and with nothing to do
    let root = plan(&git, &RebaseTarget::default(), &plain).await.unwrap();
    assert_eq!(root.steps.len(), 4);
    let nothing = plan(&git, &upstream("HEAD"), &plain).await.unwrap();
    assert!(nothing.steps.is_empty());
    let error = plan(&git, &upstream("nope"), &plain).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::RevisionNotFound);

    assert_eq!(repo.run(&["status", "--porcelain=v2", "--branch"]), before);
    assert_eq!(repo.run(&["worktree", "list"]).lines().count(), 1);
    assert!(!repo.exists("ran"));
    assert_eq!(state(&git).await.unwrap(), None);
}

#[tokio::test]
async fn every_simple_step() {
    let sandbox = Sandbox::new();
    hostile(&sandbox);
    let repo = sandbox.repo("repo");
    repo.commit_file("base", "0", "base");
    let odd = "Été \"q\" 'q' `x` $HOME\n\n#12 stays\n; stays\n\nend";
    let mut commits = Vec::new();
    for (name, message) in [
        ("a", "a"),
        ("b", odd),
        ("c", "squash! c\n\n# c body"),
        ("d", "d"),
        ("e", "e"),
        ("f", "f"),
    ] {
        repo.write(name, name);
        repo.stage_all();
        sandbox.tick();
        repo.run(&[
            "-c",
            "i18n.commitEncoding=UTF-8",
            "commit",
            "-q",
            "--cleanup=verbatim",
            "--author=Zoé <z@x>",
            "-m",
            message,
        ]);
        commits.push(repo.rev("HEAD"));
    }
    let git = git(&repo).await;
    let options = RebaseOptions::default();
    let steps = [
        RebaseStep::Reword {
            commit: id(&commits[5]),
            message: Some("fixup! new é \"q\"  \n\n\n# comment\n\n; other\n".to_owned()),
        },
        pick(&commits[1]),
        // Without a message: completes that of the previous commit.
        RebaseStep::Squash {
            commit: id(&commits[2]),
            message: None,
        },
        RebaseStep::Exec {
            command: "echo \"done $(git log -1 --format=%s | wc -l)\" > .git/exec-ran".to_owned(),
        },
        pick(&commits[0]),
        RebaseStep::Fixup {
            commit: id(&commits[4]),
            use_message: true,
        },
        RebaseStep::Drop {
            commit: id(&commits[3]),
        },
        RebaseStep::Message {
            message: "last\n\n#1".to_owned(),
        },
    ];
    let result = execute(&git, &upstream("HEAD~6"), &options, &steps).await;
    assert_completed(&repo, &result);
    assert_eq!(
        repo.message("HEAD~2"),
        "fixup! new é \"q\"\n\n# comment\n\n; other"
    );
    assert_eq!(repo.message("HEAD~1"), format!("{odd}\n\n# c body"));
    assert_eq!(repo.message("HEAD"), "last\n\n#1");
    let authors = repo.run(&["log", "--encoding=UTF-8", "--format=%an", "HEAD~3..HEAD"]);
    assert_eq!(authors, "Zoé\nZoé\nZoé\n");
    let files = repo.run(&["ls-tree", "--name-only", "HEAD"]);
    assert_eq!(files, "a\nb\nbase\nc\ne\nf\n");
    assert!(repo.exists(".git/exec-ran"));
}

#[tokio::test]
async fn invalid_lists() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let commits = series(&repo, &["a", "b"]);
    let git = git(&repo).await;
    let target = upstream("HEAD~2");
    let options = RebaseOptions::default();
    let head = repo.rev("HEAD");
    let fixup = RebaseStep::Fixup {
        commit: id(&commits[0]),
        use_message: false,
    };
    for steps in [
        vec![],
        vec![fixup],
        vec![RebaseStep::Exec {
            command: "a\nb".to_owned(),
        }],
        vec![RebaseStep::Reword {
            commit: id(&commits[0]),
            message: Some("\n".to_owned()),
        }],
    ] {
        let error = start(&git, &target, &options, &head, &steps)
            .await
            .unwrap_err();
        assert_eq!(error.kind, GitErrorKind::InvalidInput, "{steps:?}");
    }
    let steps = [pick(&commits[0])];
    let error = start(&git, &target, &options, &commits[0], &steps)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::StaleDiff);
    assert_eq!(repo.rev("HEAD"), head);

    // Dropping everything is possible, if it is explicit.
    let steps: Vec<_> = commits
        .iter()
        .map(|commit| RebaseStep::Drop { commit: id(commit) })
        .collect();
    let result = execute(&git, &target, &options, &steps).await;
    assert_completed(&repo, &result);
    assert_eq!(repo.subjects("HEAD"), ["base"]);
}

/// `base`, then commits that all change `file`, with these messages.
fn conflicting(repo: &TestRepo, messages: &[&str]) -> Vec<String> {
    repo.commit_file("file", "0\n", "base");
    messages
        .iter()
        .enumerate()
        .map(|(index, message)| {
            repo.write("file", format!("{}\n", index + 1));
            repo.stage_all();
            repo.sandbox().tick();
            repo.run(&["commit", "-q", "--cleanup=verbatim", "-m", message]);
            repo.rev("HEAD")
        })
        .collect()
}

fn resolve(repo: &TestRepo, content: &str) {
    repo.write("file", content);
    repo.stage_all();
}

#[tokio::test]
async fn conflict_then_continue_skip_or_abort() {
    let sandbox = Sandbox::new();
    hostile(&sandbox);
    let repo = sandbox.repo("repo");
    let commits = conflicting(
        &repo,
        &["one\n\n#1 stays\n; stays", "two\n\n#2 stays", "three"],
    );
    let last = repo.commit_file("other", "x", "last");
    let git = git(&repo).await;
    let options = RebaseOptions::default();
    let target = upstream("HEAD~4");
    let steps = [
        pick(&commits[1]),
        RebaseStep::Reword {
            commit: id(&commits[0]),
            message: Some("ONE\n\n# new".to_owned()),
        },
        RebaseStep::Drop {
            commit: id(&commits[2]),
        },
        pick(&last),
    ];
    let result = execute(&git, &target, &options, &steps).await;
    assert_eq!(stop(&result), StopReason::Conflicts);
    let OperationOutcome::Stopped {
        commit, conflicts, ..
    } = &result.outcome
    else {
        unreachable!()
    };
    assert_eq!(commit.as_ref(), Some(&commits[1]));
    assert_eq!(conflicts[0].display(), "file");

    let current = state(&git).await.unwrap().unwrap();
    assert_eq!(current.branch.as_deref(), Some("main"));
    assert_eq!(current.original_head.as_ref(), Some(&last));
    assert_eq!(current.reason, StopReason::Conflicts);
    assert_eq!(current.commit.as_ref(), Some(&commits[1]));
    assert_eq!(current.message.as_deref(), Some("two\n\n#2 stays"));
    assert_eq!(current.done, steps[..1]);
    assert_eq!(current.todo, steps[1..]);
    // The commits that carry messages are not shown.
    assert_eq!(current.commits.len(), 4);

    let none = ContinueOptions::default();
    let error = continue_rebase(&git, &none).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::UnmergedFiles);
    let error = rebase(&git, &target, &options).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::OperationInProgress);

    resolve(&repo, "2\n");
    let current = state(&git).await.unwrap().unwrap();
    assert_eq!(current.reason, StopReason::Conflicts);
    assert!(current.conflicts.is_empty());
    let result = continue_rebase(&git, &none).await.unwrap();
    assert_eq!(stop(&result), StopReason::Conflicts);
    assert_eq!(repo.message("HEAD"), "two\n\n#2 stays");
    // The new message comes later: this one cannot be edited here.
    assert_eq!(state(&git).await.unwrap().unwrap().message, None);
    resolve(&repo, "1\n");
    let result = continue_rebase(&git, &none).await.unwrap();
    assert_completed(&repo, &result);
    assert_eq!(repo.message("HEAD~1"), "ONE\n\n# new");
    assert_eq!(repo.subjects("HEAD"), ["base", "two", "ONE", "last"]);

    // Again, skipping the first conflict
    repo.run(&["reset", "-q", "--hard", &last]);
    let result = execute(&git, &target, &options, &steps).await;
    assert_eq!(stop(&result), StopReason::Conflicts);
    let result = skip_rebase(&git).await.unwrap();
    assert_completed(&repo, &result);
    assert_eq!(repo.subjects("HEAD"), ["base", "ONE", "last"]);

    repo.run(&["reset", "-q", "--hard", &last]);
    execute(&git, &target, &options, &steps).await;
    abort_rebase(&git).await.unwrap();
    assert_eq!(repo.rev("main"), last);
    assert_eq!(repo.run(&["symbolic-ref", "HEAD"]), "refs/heads/main\n");
    for error in [
        abort_rebase(&git).await.unwrap_err(),
        continue_rebase(&git, &none).await.unwrap_err(),
        skip_rebase(&git).await.unwrap_err(),
        edit_todo(&git, &steps).await.unwrap_err(),
    ] {
        assert_eq!(error.kind, GitErrorKind::NoOperationInProgress);
    }

    execute(&git, &target, &options, &steps).await;
    resolve(&repo, "2\n");
    let message = ContinueOptions {
        message: Some("changed\n\n# x".to_owned()),
        ..none
    };
    continue_rebase(&git, &message).await.unwrap();
    assert_eq!(repo.message("HEAD"), "changed\n\n# x");
    quit_rebase(&git).await.unwrap();
    assert_eq!(state(&git).await.unwrap(), None);
}

#[tokio::test]
async fn conflicts_while_melding() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let commits = conflicting(&repo, &["one\n\n#1", "two\n\n#2", "three\n\n#3"]);
    let git = git(&repo).await;
    let options = RebaseOptions::default();
    let target = upstream("HEAD~3");
    let none = ContinueOptions::default();
    let first = repo.commit_file("x", "x", "first\n\n#0");
    let target_all = upstream("HEAD~4");

    // Only the first message is kept, whichever step conflicts.
    let fixup = |commit: &str| RebaseStep::Fixup {
        commit: id(commit),
        use_message: false,
    };
    let steps = [pick(&first), fixup(&commits[2]), fixup(&commits[1])];
    let result = execute(&git, &target_all, &options, &steps).await;
    assert_eq!(stop(&result), StopReason::Conflicts);
    let current = state(&git).await.unwrap().unwrap();
    assert_eq!(current.message.as_deref(), Some("first\n\n#0"));
    resolve(&repo, "3\n");
    let result = continue_rebase(&git, &none).await.unwrap();
    assert_eq!(stop(&result), StopReason::Conflicts);
    resolve(&repo, "2\n");
    let result = continue_rebase(&git, &none).await.unwrap();
    assert_completed(&repo, &result);
    assert_eq!(repo.message("HEAD"), "first\n\n#0");
    assert_eq!(repo.subjects("HEAD"), ["base", "first"]);

    // Skipping one of them
    repo.run(&["reset", "-q", "--hard", &first]);
    execute(&git, &target_all, &options, &steps).await;
    let result = skip_rebase(&git).await.unwrap();
    assert_eq!(stop(&result), StopReason::Conflicts);
    let result = skip_rebase(&git).await.unwrap();
    assert_completed(&repo, &result);
    assert_eq!(repo.message("HEAD"), "first\n\n#0");

    // Squashed messages
    repo.run(&["reset", "-q", "--hard", &commits[2]]);
    let steps = [
        pick(&commits[0]),
        RebaseStep::Squash {
            commit: id(&commits[2]),
            message: None,
        },
    ];
    let result = execute(&git, &target, &options, &steps).await;
    assert_eq!(stop(&result), StopReason::Conflicts);
    let current = state(&git).await.unwrap().unwrap();
    assert_eq!(
        current.todo,
        [RebaseStep::Message {
            message: "one\n\n#1\n\nthree\n\n#3".to_owned()
        }]
    );
    resolve(&repo, "3\n");
    let result = continue_rebase(&git, &none).await.unwrap();
    assert_completed(&repo, &result);
    assert_eq!(repo.message("HEAD"), "one\n\n#1\n\nthree\n\n#3");
}

#[tokio::test]
async fn stops_that_are_not_conflicts() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let commits = series(&repo, &["a", "b", "c"]);
    let git = git(&repo).await;
    let options = RebaseOptions::default();
    let none = ContinueOptions::default();
    let steps = [
        RebaseStep::Edit {
            commit: id(&commits[0]),
        },
        RebaseStep::Break,
        RebaseStep::Exec {
            command: "exit 3".to_owned(),
        },
        pick(&commits[1]),
        pick(&commits[2]),
    ];
    let result = execute(&git, &upstream("HEAD~3"), &options, &steps).await;
    assert_eq!(stop(&result), StopReason::Edit);
    let current = state(&git).await.unwrap().unwrap();
    assert_eq!(current.reason, StopReason::Edit);
    assert_eq!(current.commit.as_ref(), Some(&commits[0]));
    repo.write("a", "changed");
    repo.stage_all();
    let message = ContinueOptions {
        message: Some("A é\n\n# x".to_owned()),
        ..none.clone()
    };
    let result = continue_rebase(&git, &message).await.unwrap();
    assert_eq!(stop(&result), StopReason::Break);
    assert_eq!(
        state(&git).await.unwrap().unwrap().reason,
        StopReason::Break
    );
    assert_eq!(repo.message("HEAD"), "A é\n\n# x");
    assert_eq!(repo.run(&["show", "HEAD:a"]), "changed");

    let result = continue_rebase(&git, &none).await.unwrap();
    assert_eq!(stop(&result), StopReason::ExecFailed);
    let current = state(&git).await.unwrap().unwrap();
    assert_eq!(current.reason, StopReason::ExecFailed);
    assert_eq!(current.todo, steps[3..]);

    // A file in the way of the next commit
    repo.write("b", "untracked");
    let result = continue_rebase(&git, &none).await.unwrap();
    assert_eq!(stop(&result), StopReason::Blocked, "{}", result.output);
    assert_eq!(state(&git).await.unwrap().unwrap().todo, steps[3..]);
    repo.delete("b");

    // Reverse what remains, meld it into the last commit and change its message.
    let todo = [
        RebaseStep::Squash {
            commit: id(&commits[2]),
            message: None,
        },
        pick(&commits[1]),
        RebaseStep::Message {
            message: "B".to_owned(),
        },
    ];
    edit_todo(&git, &todo).await.unwrap();
    let current = state(&git).await.unwrap().unwrap();
    assert_eq!(
        current.todo,
        [
            RebaseStep::Squash {
                commit: id(&commits[2]),
                message: Some("A é\n\n# x\n\nc".to_owned()),
            },
            RebaseStep::Reword {
                commit: id(&commits[1]),
                message: Some("B".to_owned()),
            },
        ]
    );
    let result = continue_rebase(&git, &none).await.unwrap();
    assert_completed(&repo, &result);
    assert_eq!(repo.message("HEAD~1"), "A é\n\n# x\n\nc");
    assert_eq!(repo.message("HEAD"), "B");

    // Nothing left to do
    execute(
        &git,
        &upstream("HEAD~2"),
        &options,
        &[RebaseStep::Break, pick(&repo.rev("HEAD~1"))],
    )
    .await;
    edit_todo(&git, &[]).await.unwrap();
    let result = continue_rebase(&git, &none).await.unwrap();
    assert_completed(&repo, &result);
    assert_eq!(repo.subjects("HEAD"), ["base"]);
}

#[tokio::test]
async fn commits_that_become_empty() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    series(&repo, &["a"]);
    repo.branch("topic");
    repo.commit_file("b", "1", "b1");
    repo.commit_file("b", "2", "b2\n\n#1");
    repo.commit_file("c", "c", "c");
    repo.switch("main");
    repo.commit_file("b", "2", "both");
    repo.switch("topic");
    let tip = repo.rev("topic");
    let git = git(&repo).await;
    let with = |empty| RebaseOptions {
        empty: Some(empty),
        strategy: git_core::merge::StrategyOptions {
            favor: Some(git_core::merge::FavoredSide::Ours),
            ..Default::default()
        },
        ..RebaseOptions::default()
    };
    rebase(&git, &upstream("main"), &with(EmptyCommits::Skip))
        .await
        .unwrap();
    assert_eq!(repo.subjects("main..HEAD"), ["c"]);

    repo.run(&["reset", "-q", "--hard", &tip]);
    let stopping = with(EmptyCommits::Stop);
    let result = rebase(&git, &upstream("main"), &stopping).await.unwrap();
    assert_eq!(stop(&result), StopReason::EmptyCommit);
    let keep = ContinueOptions {
        allow_empty: true,
        ..ContinueOptions::default()
    };
    // The first one is left out, the second is kept.
    let result = continue_rebase(&git, &ContinueOptions::default())
        .await
        .unwrap();
    assert_eq!(stop(&result), StopReason::EmptyCommit);
    assert_eq!(
        state(&git).await.unwrap().unwrap().reason,
        StopReason::EmptyCommit
    );
    let result = continue_rebase(&git, &keep).await.unwrap();
    assert_completed(&repo, &result);
    assert_eq!(repo.subjects("main..HEAD"), ["b2", "c"]);
    assert_eq!(repo.message("HEAD~1"), "b2\n\n#1");
}

#[tokio::test]
async fn merges_in_the_range() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let commits = series(&repo, &["one"]);
    repo.run(&["branch", "middle"]);
    repo.branch("side/é");
    let side = repo.commit_file("s", "s", "side");
    repo.switch("main");
    let two = repo.commit_file("t", "t", "two");
    sandbox.tick();
    repo.run(&["merge", "-q", "--no-ff", "side/é", "-m", "Merge side\n\n#m"]);
    let merge = repo.rev("HEAD");
    let last = repo.commit_file("l", "l", "last");
    let git = git(&repo).await;
    let target = upstream("main~4");

    let flat = RebaseOptions::default();
    let steps = plan(&git, &target, &flat).await.unwrap().steps;
    assert_eq!(steps.len(), 4);

    let options = RebaseOptions {
        rebase_merges: Some(true),
        update_refs: Some(true),
        ..RebaseOptions::default()
    };
    let mut steps = plan(&git, &target, &options).await.unwrap().steps;
    for step in &mut steps {
        match step {
            RebaseStep::Pick { commit } if commit.as_str() == commits[0] => {
                *step = RebaseStep::Reword {
                    commit: commit.clone(),
                    message: Some("ONE".to_owned()),
                };
            }
            RebaseStep::Merge {
                commit, message, ..
            } => {
                assert_eq!(commit.as_ref().unwrap().as_str(), merge);
                *message = Some("Merge again\n\n#kept".to_owned());
            }
            _ => {}
        }
    }
    let result = execute(&git, &target, &options, &steps).await;
    assert_completed(&repo, &result);
    assert_eq!(repo.message("HEAD~1"), "Merge again\n\n#kept");
    assert_eq!(repo.message("HEAD~1^2"), "side");
    assert_eq!(repo.message("middle"), "ONE");
    assert_eq!(repo.rev("HEAD~1^2"), repo.rev("side/é"));
    assert_eq!(repo.rev("HEAD~1^1~1"), repo.rev("middle"));

    // A new merge, and melding into it
    repo.run(&["reset", "-q", "--hard", &last]);
    let label = |name: &str| RebaseLabel::new(name).unwrap();
    let steps = [
        pick(&side),
        RebaseStep::Label {
            name: label("mine"),
        },
        RebaseStep::Reset {
            target: label("onto"),
        },
        pick(&two),
        RebaseStep::Merge {
            commit: None,
            heads: vec![label("mine")],
            message: Some("By hand é".to_owned()),
        },
        RebaseStep::Squash {
            commit: id(&last),
            message: None,
        },
    ];
    let mut with_onto = vec![RebaseStep::Label {
        name: label("onto"),
    }];
    with_onto.extend(steps);
    let result = execute(&git, &upstream("main~3"), &options, &with_onto).await;
    assert_completed(&repo, &result);
    assert_eq!(repo.message("HEAD"), "By hand é\n\nlast");
    assert_eq!(repo.message("HEAD^2"), "side");
    assert_eq!(
        repo.run(&["ls-tree", "--name-only", "HEAD"]),
        "base\nl\none\ns\nt\n"
    );
}

#[tokio::test]
async fn refused_by_hooks_and_signoff() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let commits = series(&repo, &["a", "b"]);
    let git = git(&repo).await;
    repo.hook("pre-rebase", "echo not here >&2; exit 1");
    let target = upstream("HEAD~2");
    let options = RebaseOptions {
        signoff: true,
        ..RebaseOptions::default()
    };
    let error = rebase(&git, &target, &options).await.unwrap_err();
    assert!(error.stderr.contains("not here"), "{error:?}");
    let options = RebaseOptions {
        no_verify: true,
        ..options
    };
    let steps = [
        pick(&commits[0]),
        RebaseStep::Reword {
            commit: id(&commits[1]),
            message: Some("B\n\nRefs: 1".to_owned()),
        },
    ];
    execute(&git, &target, &options, &steps).await;
    let signoff = "Signed-off-by: Test User <test@example.com>";
    assert_eq!(repo.message("HEAD~1"), format!("a\n\n{signoff}"));
    assert_eq!(repo.message("HEAD"), format!("B\n\nRefs: 1\n{signoff}"));
}

/// A rebase that the user started in a terminal, with the comments of git in its messages.
#[tokio::test]
async fn started_elsewhere() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let commits = conflicting(&repo, &["one", "two", "three"]);
    let git = git(&repo).await;
    let list = format!("pick {}\nsquash {}\n", commits[0], commits[2]);
    repo.write(".git/list", list);
    let started = repo.try_run(&[
        "-c",
        "sequence.editor=cp .git/list",
        "rebase",
        "-i",
        "HEAD~3",
    ]);
    assert_eq!(started.code, 1, "{started:?}");
    let current = state(&git).await.unwrap().unwrap();
    assert_eq!(current.reason, StopReason::Conflicts);
    assert_eq!(current.done.len(), 2);
    resolve(&repo, "3\n");
    let result = continue_rebase(&git, &ContinueOptions::default())
        .await
        .unwrap();
    assert_completed(&repo, &result);
    assert_eq!(repo.message("HEAD"), "one\n\nthree");

    // With patches
    repo.run(&["reset", "-q", "--hard", &commits[2]]);
    let started = repo.try_run(&["rebase", "--apply", "--onto", "HEAD~3", "HEAD~1"]);
    assert_eq!(started.code, 1, "{started:?}");
    let current = state(&git).await.unwrap().unwrap();
    assert!(!current.can_edit_todo);
    assert_eq!(current.commit.as_ref(), Some(&commits[2]));
    let error = edit_todo(&git, &[RebaseStep::Break]).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::Unsupported);
    resolve(&repo, "3\n");
    let result = continue_rebase(&git, &ContinueOptions::default())
        .await
        .unwrap();
    assert_completed(&repo, &result);
}

#[tokio::test]
async fn comparing_versions() {
    let sandbox = Sandbox::new();
    hostile(&sandbox);
    sandbox.set_global_config("color.diff", "always");
    let repo = sandbox.repo("repo");
    repo.commit_file("base", "0", "base");
    let lines = |last: &str| format!("1\n2\n3\n4\n5\n6\n7\n{last}\n");
    repo.commit_file("a", lines("8"), "same é");
    repo.commit_file("b", lines("8"), "changed");
    repo.commit_file("c", lines("c"), "removed 1:  x");
    let old = repo.rev("HEAD");
    repo.run(&["reset", "-q", "--hard", "HEAD~2"]);
    repo.commit_file("b", lines("9"), "changed");
    repo.commit_file("d", "something else\nentirely\n", "added");
    let git = git(&repo).await;
    let range = |to: &str| RevisionRange {
        from: Revision::new("main~3").unwrap(),
        to: Revision::new(to).unwrap(),
        symmetric: false,
    };
    let entries = range_diff(&git, &range(&old), &range("main"))
        .await
        .unwrap();
    let find = |subject: &str| entries.iter().find(|e| e.subject == subject).unwrap();
    assert_eq!(entries.len(), 4, "{entries:?}");
    assert_eq!(find("same é").status, RangeDiffStatus::Unchanged);
    let changed = find("changed");
    assert_eq!(changed.status, RangeDiffStatus::Modified);
    assert!(changed.diff.contains("\n-+8\n++9\n"), "{}", changed.diff);
    assert_eq!(changed.old.as_ref().unwrap().position, 2);
    let removed = find("removed 1:  x");
    assert_eq!(removed.status, RangeDiffStatus::Removed);
    assert_eq!(removed.old.as_ref().unwrap().oid, old);
    assert_eq!(removed.new, None);
    assert_eq!(find("added").status, RangeDiffStatus::Added);
}

#[tokio::test]
async fn committing_in_the_middle() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let commits = series(&repo, &["a", "b"]);
    let git = git(&repo).await;
    let steps = [
        RebaseStep::Edit {
            commit: id(&commits[0]),
        },
        pick(&commits[1]),
    ];
    execute(&git, &upstream("HEAD~2"), &RebaseOptions::default(), &steps).await;
    repo.write("extra", "x");
    repo.stage_all();
    let options = CommitOptions {
        message: Some("between".to_owned()),
        ..CommitOptions::default()
    };
    commit(&git, &options).await.unwrap();
    let result = continue_rebase(&git, &ContinueOptions::default())
        .await
        .unwrap();
    assert_completed(&repo, &result);
    assert_eq!(repo.subjects("HEAD"), ["base", "a", "between", "b"]);
}

#[tokio::test]
async fn other_kinds_of_repositories() {
    let sandbox = Sandbox::new();
    // Nothing to rebase yet
    let empty = sandbox.repo("empty");
    let options = RebaseOptions::default();
    let error = plan(&git(&empty).await, &RebaseTarget::default(), &options)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::RevisionNotFound);

    let repo = sandbox.init("sha256", &["--object-format=sha256"]);
    let commits = conflicting(&repo, &["one", "two"]);
    repo.run(&["worktree", "add", "-q", "-b", "linked", "../linked é"]);
    let linked = sandbox.at(sandbox.path().join("linked é"));
    let git = git(&linked).await;
    let target = upstream("HEAD~2");
    let steps = plan(&git, &target, &options).await.unwrap().steps;
    assert_eq!(steps, [pick(&commits[0]), pick(&commits[1])]);
    let steps = [
        RebaseStep::Reword {
            commit: id(&commits[1]),
            message: Some("TWO".to_owned()),
        },
        RebaseStep::Drop {
            commit: id(&commits[0]),
        },
    ];
    let result = execute(&git, &target, &options, &steps).await;
    assert_eq!(stop(&result), StopReason::Conflicts);
    let file = git_core::RepoPath::new("file").unwrap();
    let side = git_core::conflict::ConflictSide::Theirs;
    git_core::conflict::resolve_with_side(&git, &[file], side)
        .await
        .unwrap();
    let result = continue_rebase(&git, &ContinueOptions::default())
        .await
        .unwrap();
    assert_completed(&linked, &result);
    assert_eq!(linked.subjects("HEAD"), ["base", "TWO"]);
    assert_eq!(repo.rev("main"), commits[1]);
    assert_eq!(repo.run(&["worktree", "list"]).lines().count(), 2);
}

#[tokio::test]
async fn a_cancelled_plan_leaves_nothing() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    series(&repo, &["a"]);
    let cancel = tokio_util::sync::CancellationToken::new();
    let trigger = cancel.clone();
    let git = git(&repo)
        .await
        .with_cancel(cancel)
        .with_observer(std::sync::Arc::new(move |record| {
            // While the worktree exists
            if record.command.contains("rebase") && record.result.is_none() {
                trigger.cancel();
            }
        }));
    let error = plan(&git, &upstream("HEAD~1"), &RebaseOptions::default())
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::Cancelled);
    assert_eq!(repo.run(&["worktree", "list"]).lines().count(), 1);
}
