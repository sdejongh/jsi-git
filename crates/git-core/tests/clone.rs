#![allow(clippy::unwrap_used)]

use std::fs;

use git_core::{
    GitErrorKind,
    clone::{CloneFilter, CloneOptions, clone},
    testkit::{Sandbox, TestRepo},
    validate::{BranchName, RemoteName, RemoteUrl},
};

fn url(repo: &TestRepo) -> RemoteUrl {
    RemoteUrl::new(repo.path().to_str().unwrap()).unwrap()
}

fn origin(sandbox: &Sandbox) -> TestRepo {
    let repo = sandbox.repo("origin é");
    repo.run(&["config", "uploadpack.allowFilter", "true"]);
    repo.commit_file("a file", "one\n", "one");
    repo.commit_file("dir/b", "two\n", "two");
    repo.branch("side");
    repo.commit_file("c", "three\n", "three");
    repo.switch("main");
    repo
}

#[tokio::test]
async fn options_and_progress() {
    let sandbox = Sandbox::new();
    sandbox.set_global_config("clone.defaultRemoteName", "hostile");
    let origin = origin(&sandbox);
    let git = sandbox.git(sandbox.path()).await;
    let phases = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let seen = phases.clone();
    let git = git.with_progress(move |progress| seen.lock().unwrap().push(progress.phase));

    let options = CloneOptions {
        branch: Some(BranchName::new("side").unwrap()),
        remote_name: Some(RemoteName::new("up").unwrap()),
        depth: Some(1),
        ..CloneOptions::default()
    };
    let destination = sandbox.path().join("-new é/deep copy");
    let repo = clone(&git, &url(&origin), &destination, &options)
        .await
        .unwrap();
    assert!(repo.info.is_shallow);
    let copy = sandbox.at(destination);
    assert_eq!(copy.run(&["remote"]), "up\n");
    assert_eq!(copy.run(&["rev-list", "--count", "HEAD"]), "1\n");
    assert_eq!(copy.rev("HEAD"), origin.rev("side"));
    assert!(!phases.lock().unwrap().is_empty());

    let options = CloneOptions {
        filter: Some(CloneFilter::NoBlobs),
        no_checkout: true,
        single_branch: Some(true),
        no_tags: true,
        ..CloneOptions::default()
    };
    let destination = sandbox.path().join("partial");
    clone(&git, &url(&origin), &destination, &options)
        .await
        .unwrap();
    let copy = sandbox.at(destination);
    assert_eq!(
        copy.run(&["config", "remote.hostile.partialclonefilter"])
            .trim(),
        "blob:none"
    );
    assert!(!copy.exists("a file"));

    let options = CloneOptions {
        mirror: true,
        ..CloneOptions::default()
    };
    let destination = sandbox.path().join("mirror.git");
    let repo = clone(&git, &url(&origin), &destination, &options)
        .await
        .unwrap();
    assert!(repo.info.is_bare);
}

#[tokio::test]
async fn submodules_and_empty_repositories() {
    let sandbox = Sandbox::new();
    let library = sandbox.repo("library");
    library.commit_file("lib", "1\n", "lib");
    let origin = origin(&sandbox);
    origin.run(&["submodule", "add", "--quiet", url(&library).as_str(), "sub"]);
    origin.commit("submodule");
    let git = sandbox.git(sandbox.path()).await;

    let options = CloneOptions {
        recurse_submodules: true,
        jobs: Some(2),
        ..CloneOptions::default()
    };
    let destination = sandbox.path().join("copy");
    clone(&git, &url(&origin), &destination, &options)
        .await
        .unwrap();
    assert!(destination.join("sub/lib").is_file());

    let empty = sandbox.bare("empty.git");
    let destination = sandbox.path().join("from-empty");
    clone(&git, &url(&empty), &destination, &CloneOptions::default())
        .await
        .unwrap();
}

#[tokio::test]
async fn failures_leave_existing_things_alone() {
    let sandbox = Sandbox::new();
    let origin = origin(&sandbox);
    let git = sandbox.git(sandbox.path()).await;
    let options = CloneOptions::default();

    let full = sandbox.path().join("full");
    fs::create_dir(&full).unwrap();
    fs::write(full.join("mine"), "mine").unwrap();
    let error = clone(&git, &url(&origin), &full, &options)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::AlreadyExists);
    assert!(full.join("mine").is_file());

    let nowhere = RemoteUrl::new(sandbox.path().join("nowhere").to_str().unwrap()).unwrap();
    let destination = sandbox.path().join("failed");
    let error = clone(&git, &nowhere, &destination, &options)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::RemoteNotFound);
    assert!(!destination.exists());
}

/// Cancels once git has started writing, with a server that never answers further.
#[cfg(unix)]
#[tokio::test]
async fn cancellation_removes_only_what_was_created() {
    use std::os::unix::fs::PermissionsExt;
    use tokio_util::sync::CancellationToken;

    let sandbox = Sandbox::new();
    let origin = origin(&sandbox);
    // A checkout filter that hangs, after all objects have arrived.
    let marker = sandbox.path().join("started");
    let script = sandbox.path().join("slow.sh");
    fs::write(
        &script,
        format!("#!/bin/sh\ntouch '{}'\nsleep 60\n", marker.display()),
    )
    .unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
    origin.commit_file(".gitattributes", "* filter=slow\n", "attributes");
    sandbox.set_global_config("filter.slow.smudge", script.to_str().unwrap());
    let empty = sandbox.path().join("empty");
    fs::create_dir(&empty).unwrap();

    for (destination, stays) in [
        (sandbox.path().join("a/b/c"), None),
        (empty.clone(), Some(empty.clone())),
    ] {
        let _ = fs::remove_file(&marker);
        let token = CancellationToken::new();
        let git = sandbox.git(sandbox.path()).await.with_cancel(token.clone());
        let watched = marker.clone();
        let canceller = tokio::spawn(async move {
            while !watched.exists() {
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            token.cancel();
        });
        let error = clone(&git, &url(&origin), &destination, &CloneOptions::default())
            .await
            .unwrap_err();
        canceller.await.unwrap();
        assert_eq!(error.kind, GitErrorKind::Cancelled);
        match stays {
            Some(directory) => assert_eq!(fs::read_dir(directory).unwrap().count(), 0),
            None => assert!(!sandbox.path().join("a").exists()),
        }
    }
}
