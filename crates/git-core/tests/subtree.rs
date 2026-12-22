#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind, RepoPath,
    subtree::{SubtreeOptions, add, is_installed, pull, split},
    testkit::Sandbox,
    validate::{RemoteUrl, Revision},
};

#[tokio::test]
async fn subtree_when_installed() {
    let sandbox = Sandbox::new();
    let library = sandbox.repo("lib");
    library.commit_file("l.txt", "one\n", "library");
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "one");
    let git = repo.git().await;
    let prefix = RepoPath::try_from("vendor/a lib").unwrap();
    let url = RemoteUrl::new(library.path().to_str().unwrap()).unwrap();
    let main = Revision::new("main").unwrap();
    let options = SubtreeOptions {
        squash: true,
        message: Some("Add the library".to_owned()),
    };

    if !is_installed(&git).await.unwrap() {
        eprintln!("SKIPPED: git subtree is not installed, only the refusal is tested");
        let error = add(&git, &prefix, &url, &main, &options).await.unwrap_err();
        assert_eq!(error.kind, GitErrorKind::Unsupported);
        return;
    }
    add(&git, &prefix, &url, &main, &options).await.unwrap();
    assert_eq!(repo.read("vendor/a lib/l.txt"), b"one\n");
    library.commit_file("l.txt", "two\n", "update");
    let error = pull(&git, &prefix, &url, &main, &SubtreeOptions::default())
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::UnrelatedHistories);
    pull(&git, &prefix, &url, &main, &options).await.unwrap();
    assert_eq!(repo.read("vendor/a lib/l.txt"), b"two\n");
    assert!(!split(&git, &prefix, None).await.unwrap().is_empty());
}

/// Stands in for `git-subtree` to check what it would be given.
#[cfg(unix)]
#[tokio::test]
async fn arguments_given_to_the_script() {
    use std::{fs, os::unix::fs::PermissionsExt};

    use git_core::{Git, runner::GitBinary};

    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let programs = sandbox.path().join("programs");
    fs::create_dir(&programs).unwrap();
    let script = programs.join("git-subtree");
    let record = sandbox.path().join("record");
    let content = format!("#!/bin/sh\nprintf '%s|' \"$@\" > '{}'\n", record.display());
    fs::write(&script, content).unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();

    let shared = repo.git().await;
    if is_installed(&shared).await.unwrap() {
        eprintln!("SKIPPED: the real git subtree would run instead of the script");
        return;
    }
    // Its own binary: the list of subcommands is cached per binary.
    let binary = GitBinary::discover(Some(shared.binary().path()))
        .await
        .unwrap();
    let search_path = format!("{}:{}", programs.display(), std::env::var("PATH").unwrap());
    let git = sandbox
        .env()
        .into_iter()
        .fold(Git::new(binary, repo.path()), |git, (key, value)| {
            git.with_env(key, value)
        })
        .with_env("PATH", search_path);

    assert!(is_installed(&git).await.unwrap());
    let options = SubtreeOptions {
        squash: true,
        message: Some("-a message".to_owned()),
    };
    add(
        &git,
        &RepoPath::try_from("a dir").unwrap(),
        &RemoteUrl::new("/some/repo").unwrap(),
        &Revision::new("main").unwrap(),
        &options,
    )
    .await
    .unwrap();
    assert_eq!(
        fs::read_to_string(&record).unwrap(),
        "add|--prefix=a dir|--squash|--message=-a message|/some/repo|main|"
    );
}
