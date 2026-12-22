#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind,
    refs::remotes,
    remote::{
        AddRemoteOptions, Refspec, RemoteHead, add_remote, prune, remove_remote, rename_remote,
        set_fetch_refspecs, set_fetch_urls, set_head, set_push_urls,
    },
    repo::OperationKind,
    sync::{
        ExpectedOid, FetchOptions, LsRemoteOptions, MirrorPushOptions, PullMode, PullOptions,
        PullOutcome, PullRequestSource, PushDestination, PushForce, PushOptions, PushRef,
        PushStatus, PushTags, RemoteSource, effective_url, fetch, fetch_pull_request, ls_remote,
        pull, push, push_destination, push_mirror,
    },
    testkit::{Sandbox, TestRepo},
    validate::{BranchName, FullRefName, RemoteName, RemoteUrl, Revision},
};

fn remote(name: &str) -> RemoteName {
    RemoteName::new(name).unwrap()
}

fn url(repo: &TestRepo) -> RemoteUrl {
    RemoteUrl::new(repo.path().to_str().unwrap()).unwrap()
}

fn push_ref(source: &str, destination: &str, force: PushForce) -> PushRef {
    PushRef {
        source: (!source.is_empty()).then(|| Revision::new(source).unwrap()),
        destination: FullRefName::new(destination).unwrap(),
        force,
    }
}

const MAIN: &str = "refs/heads/main";

/// A bare remote with one commit, and two clones of it.
fn setup(sandbox: &Sandbox) -> (TestRepo, TestRepo, TestRepo) {
    let origin = sandbox.bare("origin é.git");
    let seed = sandbox.clone_of(&origin, "seed");
    seed.commit_file("file.txt", "base\n", "base");
    seed.run(&["push", "--quiet", "origin", "HEAD"]);
    let work = sandbox.clone_of(&origin, "work");
    (origin, seed, work)
}

fn publish(repo: &TestRepo, path: &str, content: &str) -> String {
    let oid = repo.commit_file(path, content, content.trim());
    repo.run(&["push", "--quiet", "origin", "HEAD"]);
    oid
}

/// Settings that would change what the commands do or print if they were not explicit.
fn hostile(sandbox: &Sandbox) {
    for (key, value) in [
        ("pull.ff", "only"),
        ("pull.rebase", "true"),
        ("merge.ff", "only"),
        ("merge.autoStash", "true"),
        ("push.default", "matching"),
        ("push.followTags", "true"),
        ("fetch.prune", "false"),
        ("status.showUntrackedFiles", "no"),
        ("log.decorate", "full"),
    ] {
        sandbox.set_global_config(key, value);
    }
}

#[tokio::test]
async fn remotes_are_configured() {
    let sandbox = Sandbox::new();
    let (origin, _seed, work) = setup(&sandbox);
    let git = work.git().await;
    let name = remote("team/é.1");

    let options = AddRemoteOptions {
        fetch: true,
        tags: Some(false),
        ..AddRemoteOptions::default()
    };
    add_remote(&git, &name, &url(&origin), &options)
        .await
        .unwrap();
    assert!(!work.rev("refs/remotes/team/é.1/main").is_empty());
    let again = add_remote(&git, &name, &url(&origin), &options).await;
    assert_eq!(again.unwrap_err().kind, GitErrorKind::AlreadyExists);

    let other = remote("other");
    rename_remote(&git, &name, &other).await.unwrap();
    let urls = [RemoteUrl::new("/a b").unwrap(), url(&origin)];
    set_fetch_urls(&git, &other, &urls).await.unwrap();
    set_push_urls(&git, &other, &urls).await.unwrap();
    let specs = [
        Refspec::new("+refs/heads/*:refs/remotes/other/*").unwrap(),
        Refspec::new("^refs/heads/tmp/*").unwrap(),
    ];
    set_fetch_refspecs(&git, &other, &specs).await.unwrap();
    let found = remotes(&git).await.unwrap();
    let configured = found.iter().find(|found| found.name == "other").unwrap();
    assert_eq!(configured.urls, ["/a b", url(&origin).as_str()]);
    assert_eq!(configured.push_urls, configured.urls);
    assert_eq!(configured.fetch_refspecs.len(), 2);
    set_push_urls(&git, &other, &[]).await.unwrap();
    let found = remotes(&git).await.unwrap();
    assert!(found.iter().all(|remote| remote.push_urls.is_empty()));

    let missing = set_fetch_urls(&git, &remote("nope"), &urls).await;
    assert_eq!(missing.unwrap_err().kind, GitErrorKind::RemoteNotFound);

    remove_remote(&git, &other).await.unwrap();
    assert_eq!(remotes(&git).await.unwrap().len(), 1);
    let missing = remove_remote(&git, &other).await;
    assert_eq!(missing.unwrap_err().kind, GitErrorKind::RemoteNotFound);
}

#[tokio::test]
async fn head_and_prune() {
    let sandbox = Sandbox::new();
    let (_origin, seed, work) = setup(&sandbox);
    seed.run(&["push", "--quiet", "origin", "HEAD:refs/heads/feat/é"]);
    let git = work.git().await;
    fetch(&git, &FetchOptions::default()).await.unwrap();
    let name = remote("origin");

    let branch = RemoteHead::Branch {
        name: BranchName::new("feat/é").unwrap(),
    };
    set_head(&git, &name, &branch).await.unwrap();
    let head = ["symbolic-ref", "refs/remotes/origin/HEAD"];
    assert_eq!(work.run(&head), "refs/remotes/origin/feat/é\n");
    set_head(&git, &name, &RemoteHead::Delete).await.unwrap();
    assert!(work.try_run(&head).code != 0);
    set_head(&git, &name, &RemoteHead::Auto).await.unwrap();
    assert_eq!(work.run(&head), "refs/remotes/origin/main\n");

    seed.run(&["push", "--quiet", "origin", ":refs/heads/feat/é"]);
    assert_eq!(prune(&git, &name, true).await.unwrap(), ["origin/feat/é"]);
    assert_eq!(prune(&git, &name, false).await.unwrap(), ["origin/feat/é"]);
    assert_eq!(
        prune(&git, &name, false).await.unwrap(),
        Vec::<String>::new()
    );
}

#[tokio::test]
async fn downloads_a_pull_request_without_a_ref() {
    let sandbox = Sandbox::new();
    hostile(&sandbox);
    let (origin, seed, work) = setup(&sandbox);
    let base = seed.rev("HEAD");
    seed.run(&["switch", "--quiet", "--create", "topic"]);
    let head = seed.commit_file("topic.txt", "new\n", "topic");
    seed.run(&["push", "--quiet", "origin", "HEAD:refs/pull/1/head"]);
    seed.run(&["switch", "--quiet", "main"]);
    let target = publish(&seed, "other.txt", "other\n");

    let git = work.git().await;
    let refs = work.run(&["for-each-ref"]);
    let source = PullRequestSource {
        head_ref: FullRefName::new("refs/pull/1/head").unwrap(),
        head: Revision::new(&head).unwrap(),
        base: Revision::new(&target).unwrap(),
        target_branch: BranchName::new("main").unwrap(),
    };
    let range = fetch_pull_request(&git, &remote("origin"), &source)
        .await
        .unwrap();
    assert_eq!((range.base, range.head), (base.clone(), head.clone()));
    assert_eq!(work.run(&["for-each-ref"]), refs);
    assert!(!work.path().join(".git/FETCH_HEAD").exists());

    // Everything is there: the server is not needed any more.
    std::fs::rename(origin.path(), sandbox.path().join("away")).unwrap();
    fetch_pull_request(&git, &remote("origin"), &source)
        .await
        .unwrap();
    std::fs::rename(sandbox.path().join("away"), origin.path()).unwrap();

    // The target was deleted, and the pull request was changed since.
    let source = PullRequestSource {
        target_branch: BranchName::new("gone").unwrap(),
        base: Revision::new(&base).unwrap(),
        ..source
    };
    let other = sandbox.clone_of(&origin, "other");
    let git = other.git().await;
    let range = fetch_pull_request(&git, &remote("origin"), &source)
        .await
        .unwrap();
    assert_eq!((range.base, range.head), (base, head));
    let gone = PullRequestSource {
        head: Revision::new("1234567890123456789012345678901234567890").unwrap(),
        ..source
    };
    let error = fetch_pull_request(&git, &remote("origin"), &gone)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::RevisionNotFound);
}

#[tokio::test]
async fn effective_address() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.run(&["remote", "add", "origin", "gh:octo/demo"]);
    repo.run(&["config", "url.https://github.com/.insteadOf", "gh:"]);
    let url = effective_url(&repo.git().await, &remote("origin")).await;
    assert_eq!(url.unwrap(), "https://github.com/octo/demo");
}

#[tokio::test]
async fn fetch_reports_what_changed() {
    let sandbox = Sandbox::new();
    hostile(&sandbox);
    let (origin, seed, work) = setup(&sandbox);
    seed.run(&["push", "--quiet", "origin", "HEAD:refs/heads/gone"]);
    let git = work.git().await;
    let added = fetch(&git, &FetchOptions::default()).await.unwrap();
    assert_eq!(added.len(), 1);
    assert_eq!(added[0].old_oid, None);

    seed.run(&["push", "--quiet", "origin", ":refs/heads/gone"]);
    let oid = publish(&seed, "file.txt", "more\n");
    seed.run(&["tag", "v1"]);
    seed.run(&["push", "--quiet", "origin", "v1"]);
    let options = FetchOptions {
        remote: Some(remote("origin")),
        prune: Some(true),
        tags: Some(true),
        ..FetchOptions::default()
    };
    let changed = fetch(&git, &options).await.unwrap();
    let summary: Vec<_> = changed
        .iter()
        .map(|change| (change.name.as_str(), change.new_oid.as_deref()))
        .collect();
    assert_eq!(
        summary,
        [
            ("refs/remotes/origin/gone", None),
            ("refs/remotes/origin/main", Some(oid.as_str())),
            ("refs/tags/v1", Some(oid.as_str())),
        ]
    );

    // A mirror that prunes must not delete the restore points.
    let mirror = sandbox.bare("mirror.git");
    mirror.run(&[
        "remote",
        "add",
        "--mirror=fetch",
        "origin",
        url(&origin).as_str(),
    ]);
    mirror.run(&["fetch", "--quiet", "origin"]);
    mirror.run(&["update-ref", "refs/jsi-git/undo/1", "refs/heads/main"]);
    for remote_name in [Some(remote("origin")), None] {
        let options = FetchOptions {
            remote: remote_name,
            prune: Some(true),
            ..FetchOptions::default()
        };
        fetch(&mirror.git().await, &options).await.unwrap();
        assert_eq!(mirror.rev("refs/jsi-git/undo/1"), oid);
    }
    prune(&mirror.git().await, &remote("origin"), false)
        .await
        .unwrap();
    assert_eq!(mirror.rev("refs/jsi-git/undo/1"), oid);

    let missing = FetchOptions {
        remote: Some(remote("nowhere")),
        ..FetchOptions::default()
    };
    let error = fetch(&git, &missing).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::RemoteNotFound);
}

#[tokio::test]
async fn pull_outcomes() {
    let sandbox = Sandbox::new();
    hostile(&sandbox);
    let (_origin, seed, work) = setup(&sandbox);
    let git = work.git().await;
    let with = |mode| PullOptions {
        mode: Some(mode),
        ..PullOptions::default()
    };

    let result = pull(&git, &with(PullMode::Merge)).await.unwrap();
    assert_eq!(result.outcome, PullOutcome::UpToDate);

    let oid = publish(&seed, "a", "a\n");
    let result = pull(&git, &with(PullMode::Merge)).await.unwrap();
    assert_eq!(result.outcome, PullOutcome::FastForwarded);
    assert_eq!(result.new_oid.as_deref(), Some(oid.as_str()));

    publish(&seed, "b", "b\n");
    work.commit_file("local", "local\n", "local");
    let refused = pull(&git, &with(PullMode::FastForwardOnly)).await;
    assert_eq!(refused.unwrap_err().kind, GitErrorKind::NonFastForward);
    let result = pull(&git, &with(PullMode::Merge)).await.unwrap();
    assert_eq!(result.outcome, PullOutcome::Merged);

    publish(&seed, "c", "c\n");
    let result = pull(&git, &with(PullMode::Rebase)).await.unwrap();
    assert_eq!(result.outcome, PullOutcome::Rebased);

    work.run(&["reset", "--quiet", "--hard", "origin/main"]);
    publish(&seed, "d", "d\n");
    let result = pull(&git, &with(PullMode::MergeCommit)).await.unwrap();
    assert_eq!(result.outcome, PullOutcome::Merged);
}

#[tokio::test]
async fn pull_conflicts_and_autostash() {
    let sandbox = Sandbox::new();
    let (_origin, seed, work) = setup(&sandbox);
    let git = work.git().await;
    publish(&seed, "file.txt", "theirs\n");

    // Local changes in the way, stashed then put back with a conflict.
    work.write("file.txt", "uncommitted\n");
    let refused = pull(&git, &PullOptions::default()).await;
    assert_eq!(refused.unwrap_err().kind, GitErrorKind::DirtyWorktree);
    let options = PullOptions {
        autostash: Some(true),
        ..PullOptions::default()
    };
    let result = pull(&git, &options).await.unwrap();
    assert_eq!(result.outcome, PullOutcome::FastForwarded);
    assert_eq!(result.autostash_conflicts.len(), 1);

    work.run(&["reset", "--quiet", "--hard", "origin/main~1"]);
    work.write("file.txt", "uncommitted again\n");
    let options = PullOptions {
        mode: Some(PullMode::Rebase),
        ..options
    };
    let result = pull(&git, &options).await.unwrap();
    assert_eq!(result.outcome, PullOutcome::FastForwarded);
    assert_eq!(result.autostash_conflicts.len(), 1);
    assert_eq!(work.run(&["stash", "list"]).lines().count(), 2);

    for (mode, operation, abort) in [
        (PullMode::Merge, OperationKind::Merge, "merge"),
        (PullMode::Rebase, OperationKind::Rebase, "rebase"),
    ] {
        work.run(&["reset", "--quiet", "--hard", "origin/main~1"]);
        work.commit_file("file.txt", "ours\n", "ours");
        let options = PullOptions {
            mode: Some(mode),
            remote: Some(remote("origin")),
            branch: Some(BranchName::new("main").unwrap()),
            ..PullOptions::default()
        };
        let result = pull(&git, &options).await.unwrap();
        let PullOutcome::Conflicts {
            operation: found,
            files,
        } = result.outcome
        else {
            panic!("{result:?}");
        };
        assert_eq!(found, operation);
        assert_eq!(files[0].display(), "file.txt");
        // Pulling again while stopped is an error, not a new conflict.
        assert!(pull(&git, &options).await.is_err());
        work.run(&[abort, "--abort"]);
    }
}

#[tokio::test]
async fn pull_without_upstream_or_commits() {
    let sandbox = Sandbox::new();
    let (origin, _seed, _work) = setup(&sandbox);
    let fresh = sandbox.repo("fresh");
    let git = fresh.git().await;
    fresh.run(&["remote", "add", "origin", url(&origin).as_str()]);
    let options = PullOptions {
        remote: Some(remote("origin")),
        branch: Some(BranchName::new("main").unwrap()),
        ..PullOptions::default()
    };
    let result = pull(&git, &options).await.unwrap();
    assert_eq!(result.outcome, PullOutcome::FastForwarded);
    assert_eq!(result.old_oid, None);

    fresh.branch("alone");
    let error = pull(&git, &PullOptions::default()).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::NoUpstream);

    fresh.run(&["checkout", "--quiet", "--detach"]);
    assert!(pull(&git, &PullOptions::default()).await.is_err());
}

#[tokio::test]
async fn deleted_upstream() {
    let sandbox = Sandbox::new();
    let (_origin, seed, work) = setup(&sandbox);
    seed.run(&["push", "--quiet", "origin", "HEAD:refs/heads/topic/é"]);
    work.run(&["fetch", "--quiet"]);
    work.run(&["switch", "--quiet", "topic/é"]);
    seed.run(&["push", "--quiet", "origin", ":refs/heads/topic/é"]);
    let options = PullOptions {
        prune: Some(true),
        ..PullOptions::default()
    };
    let error = pull(&work.git().await, &options).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::NoUpstream);
}

#[tokio::test]
async fn push_results_per_ref() {
    let sandbox = Sandbox::new();
    hostile(&sandbox);
    let (origin, seed, work) = setup(&sandbox);
    let git = work.git().await;
    let name = remote("origin");
    let options = PushOptions::default();

    work.branch("feat/é");
    work.commit_file("a", "a\n", "a");
    let refs = [push_ref(
        "refs/heads/feat/é",
        "refs/heads/feat/é",
        PushForce::No,
    )];
    let upstream = PushOptions {
        set_upstream: true,
        ..PushOptions::default()
    };
    let result = push(&git, &name, &refs, &upstream).await.unwrap();
    assert!(result.success);
    assert_eq!(result.refs[0].status, PushStatus::Created);
    assert_eq!(result.refs[0].destination, "refs/heads/feat/é");
    let branch = BranchName::new("feat/é").unwrap();
    assert_eq!(
        push_destination(&git, &branch).await.unwrap(),
        Some(PushDestination {
            remote: "origin".to_owned(),
            destination: "refs/heads/feat/é".to_owned(),
            is_configured: true,
        })
    );
    // A branch started from another one, which git took as its upstream.
    work.run(&["branch", "--track", "topic", "origin/main"]);
    work.run(&["config", "push.default", "simple"]);
    let topic = BranchName::new("topic").unwrap();
    assert_eq!(
        push_destination(&git, &topic).await.unwrap(),
        Some(PushDestination {
            remote: "origin".to_owned(),
            destination: "refs/heads/topic".to_owned(),
            is_configured: false,
        })
    );
    work.run(&["config", "push.default", "upstream"]);
    let found = push_destination(&git, &topic).await.unwrap().unwrap();
    assert_eq!(
        (found.destination.as_str(), found.is_configured),
        (MAIN, true)
    );
    work.run(&["config", "--unset", "push.default"]);
    let none = BranchName::new("none").unwrap();
    assert_eq!(push_destination(&git, &none).await.unwrap(), None);

    // One ref is rejected, the other goes through.
    publish(&seed, "b", "b\n");
    work.switch("main");
    work.commit_file("c", "c\n", "c");
    let refs = [
        push_ref(MAIN, MAIN, PushForce::No),
        push_ref(MAIN, "refs/heads/copy", PushForce::No),
    ];
    let result = push(&git, &name, &refs, &options).await.unwrap();
    assert!(!result.success);
    let status = |destination: &str| {
        let found = result.refs.iter().find(|r| r.destination == destination);
        found.unwrap().status
    };
    assert_eq!(status(MAIN), PushStatus::NonFastForward);
    assert_eq!(status("refs/heads/copy"), PushStatus::Created);

    let atomic = PushOptions {
        atomic: true,
        ..PushOptions::default()
    };
    let refs = [
        push_ref(MAIN, MAIN, PushForce::No),
        push_ref(MAIN, "refs/heads/atomic", PushForce::No),
    ];
    let result = push(&git, &name, &refs, &atomic).await.unwrap();
    assert!(!result.success);
    assert!(origin.try_run(&["rev-parse", "--verify", "atomic"]).code != 0);

    // A lease on what was seen before someone else pushed, even after fetching.
    let seen = ExpectedOid::new(work.rev("origin/main")).unwrap();
    work.run(&["fetch", "--quiet"]);
    let lease = [push_ref(
        MAIN,
        MAIN,
        PushForce::WithLease { expected: seen },
    )];
    let result = push(&git, &name, &lease, &options).await.unwrap();
    assert_eq!(result.refs[0].status, PushStatus::LeaseRejected);
    let expected = ExpectedOid::new(work.rev("origin/main")).unwrap();
    let lease = [push_ref(MAIN, MAIN, PushForce::WithLease { expected })];
    let result = push(&git, &name, &lease, &options).await.unwrap();
    assert_eq!(result.refs[0].status, PushStatus::Forced);
    assert_eq!(origin.rev("main"), work.rev("main"));

    work.run(&["reset", "--quiet", "--hard", "HEAD~1"]);
    let force = [push_ref(MAIN, MAIN, PushForce::Yes)];
    let result = push(&git, &name, &force, &options).await.unwrap();
    assert_eq!(result.refs[0].status, PushStatus::Forced);
    let result = push(&git, &name, &force, &options).await.unwrap();
    assert_eq!(result.refs[0].status, PushStatus::UpToDate);

    let delete = [push_ref("", "refs/heads/feat/é", PushForce::No)];
    let result = push(&git, &name, &delete, &options).await.unwrap();
    assert_eq!(result.refs[0].status, PushStatus::Deleted);
    assert_eq!(result.refs[0].source, None);

    let bad = [push_ref("HEAD:file.txt", MAIN, PushForce::No)];
    let error = push(&git, &name, &bad, &options).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::InvalidInput);
    let error = push(&git, &name, &[], &options).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::InvalidInput);
}

#[tokio::test]
async fn push_tags_and_options() {
    let sandbox = Sandbox::new();
    let (origin, _seed, work) = setup(&sandbox);
    origin.run(&["config", "receive.advertisePushOptions", "true"]);
    let git = work.git().await;
    let name = remote("origin");
    work.commit_file("a", "a\n", "a");
    work.run(&["tag", "--annotate", "-m", "v", "v1"]);
    work.run(&["tag", "light"]);

    let options = PushOptions {
        tags: PushTags::Follow,
        push_options: vec!["ci.skip é".to_owned()],
        ..PushOptions::default()
    };
    let refs = [push_ref(MAIN, MAIN, PushForce::No)];
    let dry = PushOptions {
        dry_run: true,
        ..options.clone()
    };
    push(&git, &name, &refs, &dry).await.unwrap();
    assert!(origin.try_run(&["rev-parse", "--verify", "v1"]).code != 0);
    let result = push(&git, &name, &refs, &options).await.unwrap();
    assert_eq!(result.refs.len(), 2);
    assert!(origin.try_run(&["rev-parse", "--verify", "light"]).code != 0);
    let all = PushOptions {
        tags: PushTags::All,
        all_branches: true,
        ..PushOptions::default()
    };
    push(&git, &name, &[], &all).await.unwrap();
    assert_eq!(origin.rev("light"), work.rev("light"));
}

#[tokio::test]
async fn mirror_push_keeps_restore_points_local() {
    let sandbox = Sandbox::new();
    let (origin, _seed, work) = setup(&sandbox);
    let backup = sandbox.bare("backup.git");
    let git = work.git().await;
    let name = remote("backup");
    work.run(&[
        "remote",
        "add",
        "--mirror=push",
        "backup",
        url(&backup).as_str(),
    ]);
    work.run(&["branch", "extra"]);
    work.run(&["tag", "v1"]);
    work.run(&["update-ref", "refs/jsi-git/undo/1", "HEAD"]);
    backup.run(&[
        "fetch",
        "--quiet",
        url(&origin).as_str(),
        "main:refs/heads/stale",
    ]);
    backup.run(&[
        "fetch",
        "--quiet",
        url(&origin).as_str(),
        "main:refs/jsi-git/theirs",
    ]);

    let result = push_mirror(&git, &name, &MirrorPushOptions::default())
        .await
        .unwrap();
    assert!(result.success, "{result:?}");
    let refs = backup.run(&["for-each-ref", "--format=%(refname)"]);
    assert_eq!(
        refs.lines().collect::<Vec<_>>(),
        [
            "refs/heads/extra",
            "refs/heads/main",
            // Theirs is neither deleted nor replaced.
            "refs/jsi-git/theirs",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/main",
            "refs/tags/v1",
        ]
    );
}

#[cfg(unix)]
fn hook(repo: &TestRepo, relative: &str, script: &str) {
    use std::os::unix::fs::PermissionsExt;
    repo.write(relative, format!("#!/bin/sh\n{script}\n"));
    let path = repo.path().join(relative);
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn hooks_decline() {
    let sandbox = Sandbox::new();
    let (origin, _seed, work) = setup(&sandbox);
    let git = work.git().await;
    let name = remote("origin");
    work.commit_file("a", "a\n", "a");
    let refs = [push_ref(MAIN, MAIN, PushForce::No)];

    hook(&origin, "hooks/pre-receive", "echo 'no thanks'; exit 1");
    let result = push(&git, &name, &refs, &PushOptions::default())
        .await
        .unwrap();
    assert_eq!(result.refs[0].status, PushStatus::RemoteRejected);
    assert!(result.messages.contains("no thanks"), "{}", result.messages);

    hook(
        &work,
        ".git/hooks/pre-push",
        "echo 'To x'; echo nope >&2; exit 1",
    );
    let error = push(&git, &name, &refs, &PushOptions::default())
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::HookFailed);
}

#[tokio::test]
async fn ask_another_repository() {
    let sandbox = Sandbox::new();
    let (origin, seed, work) = setup(&sandbox);
    seed.run(&["tag", "--annotate", "-m", "v", "v1"]);
    seed.run(&["push", "--quiet", "origin", "v1"]);
    let git = work.git().await;

    let source = RemoteSource::Url { url: url(&origin) };
    let found = ls_remote(&git, &source, &LsRemoteOptions::default())
        .await
        .unwrap();
    assert_eq!(found.default_branch.as_deref(), Some(MAIN));
    let names: Vec<_> = found.refs.iter().map(|r| r.name.as_str()).collect();
    assert_eq!(names, ["HEAD", MAIN, "refs/tags/v1"]);
    assert_eq!(found.refs[2].peeled, Some(seed.rev("v1^{commit}")));

    let source = RemoteSource::Name {
        name: remote("origin"),
    };
    let options = LsRemoteOptions {
        tags: true,
        ..LsRemoteOptions::default()
    };
    let found = ls_remote(&git, &source, &options).await.unwrap();
    assert_eq!(found.refs.len(), 1);

    let empty = sandbox.bare("empty.git");
    let source = RemoteSource::Url { url: url(&empty) };
    let found = ls_remote(&git, &source, &LsRemoteOptions::default())
        .await
        .unwrap();
    assert!(found.refs.is_empty());
}
