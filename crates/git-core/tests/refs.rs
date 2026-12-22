#![allow(clippy::unwrap_used)]

use git_core::{
    refs::{local_branches, merged_branches, remote_branches, remotes, tags},
    testkit::{FIRST_DATE, Sandbox, USER_NAME},
    validate::Revision,
};

#[tokio::test]
async fn an_empty_repository_has_no_refs() {
    let sandbox = Sandbox::new();
    let git = sandbox.repo("repo").git().await;
    assert_eq!(local_branches(&git).await.unwrap(), []);
    assert_eq!(remote_branches(&git).await.unwrap(), []);
    assert_eq!(tags(&git).await.unwrap(), []);
    assert_eq!(remotes(&git).await.unwrap(), []);
}

#[tokio::test]
async fn local_branches_with_upstreams() {
    let sandbox = Sandbox::new();
    let origin = sandbox.repo("origin");
    origin.commit_file("a", "1", "one");
    origin.run(&["branch", "gone"]);
    let repo = sandbox.clone_of(&origin, "repo");
    repo.run(&["branch", "--track", "gone", "origin/gone"]);
    origin.commit_file("a", "2", "two");
    repo.run(&["fetch", "--quiet"]);
    repo.run(&["update-ref", "-d", "refs/remotes/origin/gone"]);
    repo.run(&["branch", "é,x"]);
    repo.commit_file("b", "1", "local, \"quoted\" change");
    repo.run(&["branch", "--track", "on-local", "main"]);
    repo.run(&["update-ref", "refs/jsi-git/undo/1", "HEAD"]);
    repo.run(&["worktree", "add", "--quiet", "../other", "é,x"]);

    let branches = local_branches(&repo.git().await).await.unwrap();
    let names: Vec<_> = branches.iter().map(|branch| branch.name.as_str()).collect();
    assert_eq!(names, ["gone", "main", "on-local", "é,x"]);
    let [gone, main, on_local, other] = &branches[..] else {
        unreachable!()
    };

    assert!(gone.upstream.as_ref().unwrap().gone);
    assert!(main.is_head && !other.is_head);
    let upstream = main.upstream.as_ref().unwrap();
    assert_eq!(upstream.name, "origin/main");
    assert_eq!(upstream.remote.as_deref(), Some("origin"));
    assert_eq!(
        (upstream.ahead, upstream.behind, upstream.gone),
        (1, 1, false)
    );
    assert_eq!(on_local.upstream.as_ref().unwrap().remote, None);
    assert_eq!(on_local.upstream.as_ref().unwrap().name, "main");
    assert_eq!(other.upstream, None);
    assert!(other.worktree.as_ref().unwrap().ends_with("other"));
    assert_eq!(main.tip.oid, repo.rev("main"));
    assert_eq!(main.tip.subject, "local, \"quoted\" change");
    assert_eq!(main.tip.author_name, USER_NAME);
    assert!(main.tip.time > FIRST_DATE as i64);

    let head = Revision::new("main~1").unwrap();
    let merged = merged_branches(&repo.git().await, &head).await.unwrap();
    assert_eq!(merged, ["refs/heads/gone", "refs/heads/é,x"]);
}

#[tokio::test]
async fn remotes_and_their_branches() {
    let sandbox = Sandbox::new();
    let origin = sandbox.repo("origin");
    origin.commit_file("a", "1", "one");
    origin.run(&["branch", "feat/x"]);
    let repo = sandbox.clone_of(&origin, "repo");
    // Nothing forbids a remote whose name starts like another one.
    repo.run(&["config", "remote.origin/feat.url", "x"]);
    repo.run(&["remote", "add", "with.dot", "https://example.com/a b"]);
    repo.run(&["remote", "set-url", "--add", "--push", "with.dot", "p1"]);
    repo.run(&["remote", "set-url", "--add", "--push", "with.dot", "p2"]);
    let git = repo.git().await;

    let found = remotes(&git).await.unwrap();
    let names: Vec<_> = found.iter().map(|remote| remote.name.as_str()).collect();
    assert_eq!(names, ["origin", "origin/feat", "with.dot"]);
    assert_eq!(
        found[0].fetch_refspecs,
        ["+refs/heads/*:refs/remotes/origin/*"]
    );
    assert_eq!(found[2].urls, ["https://example.com/a b"]);
    assert_eq!(found[2].push_urls, ["p1", "p2"]);

    let branches = remote_branches(&git).await.unwrap();
    let branches: Vec<_> = branches
        .iter()
        .map(|branch| {
            (
                branch.remote.as_str(),
                branch.name.as_str(),
                branch.is_default,
            )
        })
        .collect();
    assert_eq!(
        branches,
        [("origin/feat", "x", false), ("origin", "main", true)]
    );
}

#[tokio::test]
async fn tags_of_all_kinds() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let commit = repo.commit_file("a", "1", "one");
    repo.run(&["tag", "light"]);
    sandbox.tick();
    repo.run(&["tag", "--annotate", "v1", "-m", "Version 1\n\nDetails"]);
    repo.run(&["tag", "file", "HEAD:a"]);
    let tags = tags(&repo.git().await).await.unwrap();
    let find = |name: &str| tags.iter().find(|tag| tag.name == name).unwrap();

    assert_eq!(tags[0].name, "v1");
    let annotated = find("v1");
    assert_eq!(annotated.target, commit);
    assert_eq!(annotated.subject, "Version 1");
    let annotation = annotated.annotation.as_ref().unwrap();
    assert_eq!(annotation.oid, repo.rev("v1"));
    assert_eq!(annotation.tagger_name, USER_NAME);
    assert!(!annotation.is_signed);
    let light = find("light");
    assert_eq!(
        (light.target.as_str(), &light.annotation),
        (commit.as_str(), &None)
    );
    assert_eq!(light.subject, "one");
    assert_eq!(find("file").time, None);
}
