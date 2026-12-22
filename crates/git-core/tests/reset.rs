#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind, RepoPath,
    reset::{ResetMode, RestoreOptions, reset, restore},
    testkit::{Sandbox, TestRepo},
    validate::Revision,
};

const FILE: &str = "é file";

fn rev(value: &str) -> Revision {
    Revision::new(value).unwrap()
}

fn path(value: &str) -> RepoPath {
    RepoPath::try_from(value).unwrap()
}

fn repo(sandbox: &Sandbox) -> TestRepo {
    let repo = sandbox.repo("repo");
    repo.commit_file(FILE, "one\n", "one");
    repo.commit_file(FILE, "two\n", "two");
    repo
}

#[tokio::test]
async fn all_modes() {
    let sandbox = Sandbox::new();
    let repo = repo(&sandbox);
    let git = repo.git().await;
    let two = repo.rev("HEAD");
    let one = repo.rev("HEAD~1");
    let back = || repo.run(&["reset", "--quiet", "--hard", &two]);
    let back_one = Some(rev("HEAD~1"));

    reset(&git, ResetMode::Soft, back_one.as_ref())
        .await
        .unwrap();
    assert_eq!(
        (repo.rev("HEAD"), repo.staged(FILE)),
        (one.clone(), "two\n".into())
    );
    back();
    reset(&git, ResetMode::Mixed, back_one.as_ref())
        .await
        .unwrap();
    assert_eq!(repo.staged(FILE), "one\n");
    assert_eq!(repo.read(FILE), b"two\n");
    back();
    repo.write(FILE, "local\n");
    let refused = reset(&git, ResetMode::Keep, back_one.as_ref()).await;
    assert_eq!(refused.unwrap_err().kind, GitErrorKind::DirtyWorktree);
    let refused = reset(&git, ResetMode::Merge, back_one.as_ref()).await;
    assert_eq!(refused.unwrap_err().kind, GitErrorKind::DirtyWorktree);
    reset(&git, ResetMode::Hard, back_one.as_ref())
        .await
        .unwrap();
    assert_eq!(repo.read(FILE), b"one\n");
    reset(&git, ResetMode::Keep, Some(&rev(&two)))
        .await
        .unwrap();
    assert_eq!(repo.read(FILE), b"two\n");
    repo.write(FILE, "staged\n");
    repo.stage_all();
    reset(&git, ResetMode::Merge, None).await.unwrap();
    assert_eq!(repo.read(FILE), b"two\n");
}

#[tokio::test]
async fn empty_repository() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.write("a", "1");
    repo.stage_all();
    let git = repo.git().await;
    reset(&git, ResetMode::Mixed, None).await.unwrap();
    assert_eq!(repo.run(&["ls-files"]), "");
    let missing = reset(&git, ResetMode::Hard, Some(&Revision::head())).await;
    assert_eq!(missing.unwrap_err().kind, GitErrorKind::RevisionNotFound);
}

#[tokio::test]
async fn restore_from_anywhere() {
    let sandbox = Sandbox::new();
    let repo = repo(&sandbox);
    repo.commit_file("dir/added later", "x\n", "three");
    let git = repo.git().await;
    let files = [path(FILE)];

    let from_first = RestoreOptions {
        source: Some(rev("HEAD~2")),
        worktree: true,
        index: false,
    };
    restore(&git, &files, &from_first).await.unwrap();
    assert_eq!(repo.read(FILE), b"one\n");
    assert_eq!(repo.staged(FILE), "two\n");

    // From the index.
    let worktree = RestoreOptions {
        worktree: true,
        ..RestoreOptions::default()
    };
    restore(&git, &files, &worktree).await.unwrap();
    assert_eq!(repo.read(FILE), b"two\n");

    let index = RestoreOptions {
        source: Some(rev("HEAD~2")),
        index: true,
        ..RestoreOptions::default()
    };
    restore(&git, &files, &index).await.unwrap();
    assert_eq!(repo.staged(FILE), "one\n");
    assert_eq!(repo.read(FILE), b"two\n");

    // A directory that does not exist in the source disappears.
    let both = RestoreOptions {
        source: Some(rev("HEAD~2")),
        worktree: true,
        index: true,
    };
    restore(&git, &[path("dir")], &both).await.unwrap();
    assert!(!repo.exists("dir/added later"));

    let neither = restore(&git, &files, &RestoreOptions::default()).await;
    assert_eq!(neither.unwrap_err().kind, GitErrorKind::InvalidInput);
    let unknown = restore(&git, &[path("nope")], &worktree).await;
    assert_eq!(unknown.unwrap_err().kind, GitErrorKind::PathNotFound);
}
