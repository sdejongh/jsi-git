#![allow(clippy::unwrap_used)]

use std::fs;

use git_core::{
    GitErrorKind,
    files::DiskPath,
    runner::Feature,
    testkit::Sandbox,
    validate::{BranchName, Revision},
    worktree::{
        AddWorktreeOptions, RemoveWorktreeOptions, WorktreeCheckout, add, content, list, lock,
        prune, relocate, remove, repair, unlock,
    },
};

fn disk(path: std::path::PathBuf) -> DiskPath {
    DiskPath::new(path).unwrap()
}

fn same(a: &DiskPath, b: &DiskPath) -> bool {
    a.as_path().canonicalize().unwrap() == b.as_path().canonicalize().unwrap()
}

fn branch(name: &str) -> BranchName {
    BranchName::new(name).unwrap()
}

#[tokio::test]
async fn add_lock_move_and_remove() {
    let sandbox = Sandbox::new();
    sandbox.set_global_config("worktree.guessRemote", "true");
    let repo = sandbox.repo("repo");
    let first = repo.commit_file("a", "1", "one");
    repo.run(&["branch", "side"]);
    let git = repo.git().await;

    let spaced = disk(sandbox.path().join("work tree é"));
    let checkout = WorktreeCheckout::Branch {
        name: branch("side"),
    };
    add(&git, &spaced, &checkout, &AddWorktreeOptions::default())
        .await
        .unwrap();
    let detached = disk(sandbox.path().join("detached"));
    add(
        &git,
        &detached,
        &WorktreeCheckout::Detached { revision: None },
        &AddWorktreeOptions {
            lock: true,
            lock_reason: Some("why\nnot".to_owned()),
            ..AddWorktreeOptions::default()
        },
    )
    .await
    .unwrap();

    let found = list(&git).await.unwrap();
    assert_eq!(found.len(), 3);
    assert!(found[0].is_main && found[0].is_current);
    assert_eq!(found[0].branch.as_deref(), Some("main"));
    let side = found.iter().find(|w| same(&w.path, &spaced)).unwrap();
    assert_eq!(side.branch.as_deref(), Some("side"));
    assert!(!side.is_main && !side.is_current && !side.is_detached);
    let other = found.iter().find(|w| same(&w.path, &detached)).unwrap();
    assert!(other.is_detached);
    assert_eq!(other.head.as_deref(), Some(first.as_str()));
    assert_eq!(other.lock_reason.as_deref(), Some("why\nnot"));

    let again = add(
        &git,
        &disk(sandbox.path().join("again")),
        &checkout,
        &AddWorktreeOptions::default(),
    )
    .await
    .unwrap_err();
    assert_eq!(again.kind, GitErrorKind::BranchCheckedOut);

    unlock(&git, &detached).await.unwrap();
    lock(&git, &detached, None).await.unwrap();
    let moved = disk(sandbox.path().join("moved"));
    assert!(relocate(&git, &detached, &moved, false).await.is_err());
    relocate(&git, &detached, &moved, true).await.unwrap();

    fs::write(spaced.as_path().join("untracked"), "x").unwrap();
    let options = RemoveWorktreeOptions::default();
    let dirty = remove(&git, &spaced, &options).await.unwrap_err();
    assert_eq!(dirty.kind, GitErrorKind::DirtyWorktree);
    let force = RemoveWorktreeOptions {
        force: true,
        ..options
    };
    remove(&git, &spaced, &force).await.unwrap();
    assert!(remove(&git, &moved, &force).await.is_err(), "locked");
    let locked = RemoveWorktreeOptions {
        locked: true,
        ..options
    };
    remove(&git, &moved, &locked).await.unwrap();
    assert_eq!(list(&git).await.unwrap().len(), 1);
}

#[tokio::test]
async fn deleted_folders_are_prunable_and_moved_ones_repairable() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "one");
    let git = repo.git().await;
    let gone = disk(sandbox.path().join("gone"));
    let new = WorktreeCheckout::NewBranch {
        name: branch("gone"),
        start: Some(Revision::head()),
        reset: false,
    };
    add(&git, &gone, &new, &AddWorktreeOptions::default())
        .await
        .unwrap();
    fs::rename(gone.as_path(), sandbox.path().join("elsewhere")).unwrap();

    assert!(list(&git).await.unwrap()[1].prunable_reason.is_some());
    let elsewhere = disk(sandbox.path().join("elsewhere"));
    repair(&git, std::slice::from_ref(&elsewhere))
        .await
        .unwrap();
    let found = list(&git).await.unwrap();
    assert!(same(&found[1].path, &elsewhere));
    assert_eq!(found[1].prunable_reason, None);

    fs::remove_dir_all(elsewhere.as_path()).unwrap();
    assert_eq!(prune(&git, true).await.unwrap().len(), 1);
    assert_eq!(list(&git).await.unwrap().len(), 2);
    prune(&git, false).await.unwrap();
    assert_eq!(list(&git).await.unwrap().len(), 1);
}

#[tokio::test]
async fn bare_and_empty_repositories() {
    let sandbox = Sandbox::new();
    let empty = sandbox.repo("empty");
    let found = list(&empty.git().await).await.unwrap();
    assert_eq!((found[0].head.as_ref(), found.len()), (None, 1));

    let bare = sandbox.bare("bare.git");
    let git = bare.git().await;
    assert!(list(&git).await.unwrap()[0].is_bare);
    let path = disk(sandbox.path().join("from bare"));
    let orphan = WorktreeCheckout::Orphan {
        name: branch("start"),
    };
    let added = add(&git, &path, &orphan, &AddWorktreeOptions::default()).await;
    if !git.supports(Feature::WorktreeOrphan) {
        assert_eq!(added.unwrap_err().kind, GitErrorKind::Unsupported);
        return;
    }
    added.unwrap();
    let found = list(&git).await.unwrap();
    assert_eq!(found[1].branch.as_deref(), Some("start"));
    assert_eq!(found[1].head, None);
}

#[tokio::test]
async fn the_worktrees_of_rebase_plans_are_hidden() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "one");
    repo.run(&[
        "worktree",
        "add",
        "--quiet",
        "--detach",
        ".git/jsi-git-plan-1-0",
    ]);
    assert_eq!(list(&repo.git().await).await.unwrap().len(), 1);
}

#[tokio::test]
async fn content_says_what_a_removal_deletes() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file(".gitignore", "*.env\n", "one");
    repo.commit_file("a", "1", "two");
    let git = repo.git().await;
    let path = disk(sandbox.path().join("other tree"));
    let checkout = WorktreeCheckout::Detached { revision: None };
    add(&git, &path, &checkout, &AddWorktreeOptions::default())
        .await
        .unwrap();
    let path = list(&git).await.unwrap()[1].path.clone();
    let found = content(&git, &path).await.unwrap();
    assert_eq!(found, Default::default());

    let other = sandbox.at(path.as_path().to_owned());
    other.commit_file("b", "1", "only here");
    other.write("a", "changed");
    other.write("new dir/é", "x");
    other.write("secret.env", "x");
    let found = content(&git, &path).await.unwrap();
    let names = |paths: &[git_core::RepoPath]| {
        let names: Vec<_> = paths.iter().map(git_core::RepoPath::display).collect();
        names.join("|")
    };
    assert_eq!(names(&found.changed), "a");
    assert_eq!(names(&found.untracked), "new dir/");
    assert_eq!(names(&found.ignored), "secret.env");
    assert_eq!(found.only_here, 1);

    let outside = disk(sandbox.path());
    let error = content(&git, &outside).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::PathNotFound);
}
