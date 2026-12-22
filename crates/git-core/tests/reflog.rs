#![allow(clippy::unwrap_used)]

use git_core::{
    reflog::{ExpireOptions, ReflogExpiry, delete_entry, entries, expire, lost_commits, recover},
    testkit::Sandbox,
    undo::{SnapshotRequest, discard, snapshot},
    validate::{BranchName, FullRefName, Revision},
};

#[tokio::test]
async fn browse_lose_and_recover() {
    let sandbox = Sandbox::new();
    sandbox.set_global_config("log.date", "relative");
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    assert!(entries(&git, None, 0, 10).await.unwrap().is_empty());
    assert!(lost_commits(&git, 10).await.unwrap().is_empty());

    repo.commit_file("a", "1", "one");
    repo.branch("doomed");
    let second = repo.commit_file("a", "2", "two");
    let third = repo.commit_file("a", "3", "three: with colon");
    repo.switch("main");
    repo.run(&["branch", "--quiet", "-D", "doomed"]);
    // A restore point does not count as a reference.
    repo.run(&["update-ref", "refs/jsi-git/undo/1", &third]);
    repo.run(&["worktree", "add", "--quiet", "--detach", "../wt"]);
    let held = sandbox
        .at(sandbox.path().join("wt"))
        .commit("held by a worktree");

    let log = entries(&git, None, 0, 100).await.unwrap();
    assert_eq!(log[0].action, "checkout");
    assert_eq!((log[1].index, log[1].action.as_str()), (1, "commit"));
    assert_eq!(log[1].message, "three: with colon");
    assert_eq!(log[1].oid, third);
    assert!(log[1].time > 1_700_000_000);
    let page = entries(&git, None, 1, 1).await.unwrap();
    assert_eq!(page, log[1..2]);
    let main = FullRefName::new("refs/heads/main").unwrap();
    assert_eq!(entries(&git, Some(&main), 0, 10).await.unwrap().len(), 1);
    let gone = FullRefName::new("refs/heads/doomed").unwrap();
    assert!(entries(&git, Some(&gone), 0, 10).await.unwrap().is_empty());

    let lost = lost_commits(&git, 100).await.unwrap();
    let oids: Vec<_> = lost.iter().map(|commit| commit.oid.as_str()).collect();
    assert_eq!(oids, [third.as_str(), second.as_str()], "not {held}");
    assert!(lost[0].is_tip && !lost[1].is_tip);
    assert!(lost[0].in_reflog);

    let name = BranchName::new("saved").unwrap();
    recover(&git, &Revision::new(&third).unwrap(), &name)
        .await
        .unwrap();
    assert_eq!(repo.rev("saved"), third);
    assert!(lost_commits(&git, 100).await.unwrap().is_empty());
}

#[tokio::test]
async fn expire_spares_the_stash() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "one");
    repo.commit_file("a", "2", "two");
    repo.write("a", "3");
    repo.run(&["stash", "push", "--quiet"]);
    let git = repo.git().await;

    delete_entry(&git, None, 0).await.unwrap();
    let stash = FullRefName::new("refs/stash").unwrap();
    assert!(delete_entry(&git, Some(&stash), 0).await.is_err());

    let options = ExpireOptions {
        expire: Some(ReflogExpiry::All),
        expire_unreachable: Some(ReflogExpiry::All),
        ..ExpireOptions::default()
    };
    expire(&git, &options).await.unwrap();
    assert!(entries(&git, None, 0, 10).await.unwrap().is_empty());
    assert_eq!(entries(&git, Some(&stash), 0, 10).await.unwrap().len(), 1);
}

#[tokio::test]
async fn restore_points_are_not_lost_commits() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "one");
    let git = repo.git().await;
    let kept = snapshot(&git, SnapshotRequest::worktree("reset"))
        .await
        .unwrap();
    let gone = snapshot(&git, SnapshotRequest::worktree("reset"))
        .await
        .unwrap();
    discard(&git, &gone).await.unwrap();
    assert!(lost_commits(&git, 100).await.unwrap().is_empty());
    discard(&git, &kept).await.unwrap();
    assert!(lost_commits(&git, 100).await.unwrap().is_empty());
}
