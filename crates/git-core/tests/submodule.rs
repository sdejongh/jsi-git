#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind, RepoPath,
    submodule::{
        AddSubmoduleOptions, SubmoduleState, UpdateSubmoduleOptions, add, content, deinit, fetch,
        foreach, init, list, remove, set_branch, set_url, sync, update,
    },
    testkit::{Sandbox, TestRepo},
    validate::{BranchName, RemoteUrl},
};

fn path(path: &str) -> RepoPath {
    RepoPath::try_from(path).unwrap()
}

fn url(repo: &TestRepo) -> RemoteUrl {
    RemoteUrl::new(repo.path().to_str().unwrap()).unwrap()
}

/// `top` contains `mid é`, which contains `leaf`.
fn nested(sandbox: &Sandbox) -> TestRepo {
    let leaf = sandbox.repo("leaf");
    leaf.commit_file("l.txt", "leaf", "leaf");
    let mid = sandbox.repo("mid");
    mid.commit_file("m.txt", "mid", "mid");
    mid.run(&["submodule", "add", "--quiet", "../leaf", "leaf"]);
    mid.commit_all("add leaf");
    let top = sandbox.repo("top");
    top.commit_file("t.txt", "top", "top");
    top.run(&["submodule", "add", "--quiet", "../mid", "libs/mid é"]);
    top.commit_all("add mid");
    top
}

#[tokio::test]
async fn nested_submodules_through_their_life() {
    let sandbox = Sandbox::new();
    sandbox.set_global_config("status.showUntrackedFiles", "no");
    sandbox.set_global_config("diff.ignoreSubmodules", "all");
    let top = nested(&sandbox);
    let clone = sandbox.clone_of(&top, "clone");
    let git = clone.git().await;
    let mid = "libs/mid é";

    let found = list(&git, true).await.unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].path, path(mid));
    assert_eq!(found[0].name.as_deref(), Some(mid));
    assert_eq!(found[0].url.as_deref(), Some("../mid"));
    assert_eq!(found[0].state, SubmoduleState::NotInitialized);

    init(&git, &[]).await.unwrap();
    let found = list(&git, false).await.unwrap();
    assert_eq!(found[0].state, SubmoduleState::NotCheckedOut);
    assert!(found[0].configured_url.as_ref().unwrap().ends_with("mid"));

    let options = UpdateSubmoduleOptions {
        init: true,
        recursive: true,
        ..UpdateSubmoduleOptions::default()
    };
    update(&git, &[path(mid)], &options).await.unwrap();
    let found = list(&git, true).await.unwrap();
    assert_eq!(found.len(), 2);
    assert_eq!(found[0].state, SubmoduleState::UpToDate);
    assert_eq!(found[1].path, path("libs/mid é/leaf"));
    assert_eq!(
        (found[1].depth, found[1].state),
        (1, SubmoduleState::UpToDate)
    );

    let inside = sandbox.at(clone.path().join(mid));
    inside.write("m.txt", "changed");
    inside.write("new", "x");
    let found = list(&git, false).await.unwrap();
    assert!(found[0].has_modified_files && found[0].has_untracked_files);
    inside.commit_all("local");
    let found = list(&git, false).await.unwrap();
    assert_eq!(found[0].state, SubmoduleState::DifferentCommit);

    let mut lines = 0;
    let output = foreach(&git, "echo \"in $name\"", true, |_| lines += 1)
        .await
        .unwrap();
    assert!(output.contains("in libs/mid é"), "{output}");
    assert!(lines >= 4);
    assert!(foreach(&git, "exit 3", false, |_| {}).await.is_err());
    assert!(foreach(&git, " ", false, |_| {}).await.is_err());
    assert!(foreach(&git, "--quiet", false, |_| {}).await.is_err());
    fetch(&git, false).await.unwrap();

    set_branch(&git, &path(mid), Some(&BranchName::new("main").unwrap()))
        .await
        .unwrap();
    assert_eq!(
        list(&git, false).await.unwrap()[0].branch.as_deref(),
        Some("main")
    );
    set_branch(&git, &path(mid), None).await.unwrap();
    set_url(&git, &path(mid), &RemoteUrl::new("../other").unwrap())
        .await
        .unwrap();
    assert_eq!(
        list(&git, false).await.unwrap()[0].url.as_deref(),
        Some("../other")
    );
    sync(&git, &[], true).await.unwrap();
    assert!(
        list(&git, false).await.unwrap()[0]
            .configured_url
            .as_ref()
            .unwrap()
            .ends_with("other")
    );

    inside.write("m.txt", "dirty again");
    deinit(&git, &[], false, false).await.unwrap();
    assert!(clone.exists("libs/mid é/m.txt"), "nothing was selected");
    assert!(deinit(&git, &[path(mid)], false, false).await.is_err());
    deinit(&git, &[], true, true).await.unwrap();
    assert!(!clone.exists("libs/mid é/m.txt"));
    assert_eq!(
        list(&git, false).await.unwrap()[0].state,
        SubmoduleState::NotInitialized
    );
}

#[tokio::test]
async fn adding_and_removing() {
    let sandbox = Sandbox::new();
    let library = sandbox.repo("my library");
    library.commit_file("a", "1", "one");
    let repo = sandbox.repo("repo");
    repo.commit_file("b", "1", "one");
    let git = repo.git().await;
    assert!(list(&git, true).await.unwrap().is_empty());

    add(
        &git,
        &url(&library),
        Some(&path("vendor/the lib")),
        &AddSubmoduleOptions {
            branch: Some(BranchName::new("main").unwrap()),
            name: Some("lib".to_owned()),
            ..AddSubmoduleOptions::default()
        },
    )
    .await
    .unwrap();
    let found = list(&git, false).await.unwrap();
    assert_eq!(found[0].name.as_deref(), Some("lib"));
    assert_eq!(found[0].branch.as_deref(), Some("main"));
    assert_eq!(found[0].state, SubmoduleState::UpToDate);
    repo.commit_all("add");

    remove(&git, &path("vendor/the lib"), false).await.unwrap();
    assert!(!repo.exists("vendor/the lib"));
    assert!(list(&git, false).await.unwrap().is_empty());
}

/// The `file` transport is refused to addresses that come from `.gitmodules`: the module keeps
/// that protection.
#[tokio::test]
async fn protections_of_git_apply() {
    let sandbox = Sandbox::new();
    let top = nested(&sandbox);
    let clone = sandbox.clone_of(&top, "clone");
    sandbox.set_global_config("protocol.file.allow", "user");
    let options = UpdateSubmoduleOptions {
        init: true,
        ..UpdateSubmoduleOptions::default()
    };
    let error = update(&clone.git().await, &[], &options).await.unwrap_err();
    assert!(
        error.stderr.contains("transport 'file' not allowed"),
        "{error:?}"
    );
}

#[tokio::test]
async fn bare_repository_and_conflicts() {
    let sandbox = Sandbox::new();
    let bare = sandbox.bare("bare.git");
    assert!(list(&bare.git().await, true).await.unwrap().is_empty());

    let repo = sandbox.repo("repo");
    let first = repo.commit_file("a", "1", "one");
    let second = repo.commit_file("a", "2", "two");
    let third = repo.commit_file("a", "3", "three");
    let stages: String = [&first, &second, &third]
        .iter()
        .enumerate()
        .map(|(stage, oid)| format!("160000 {oid} {}\tsub\n", stage + 1))
        .collect();
    repo.run_with_stdin(&["update-index", "--index-info"], stages.as_bytes());
    let found = list(&repo.git().await, false).await.unwrap();
    assert_eq!(found[0].state, SubmoduleState::Conflicted);
    assert_eq!(found[0].name, None);

    let error = add(
        &repo.git().await,
        &RemoteUrl::new("../missing").unwrap(),
        None,
        &AddSubmoduleOptions::default(),
    )
    .await
    .unwrap_err();
    assert_ne!(error.kind, GitErrorKind::Parse);
}

#[tokio::test]
async fn how_far_a_submodule_is() {
    let sandbox = Sandbox::new();
    let library = sandbox.repo("library");
    library.commit_file("a", "1", "one");
    let repo = sandbox.repo("repo");
    repo.run(&["submodule", "add", "--quiet", "../library", "lib"]);
    repo.commit_all("add");
    let git = repo.git().await;
    let distance = async || {
        let found = list(&git, false).await.unwrap();
        (found[0].ahead, found[0].behind, found[0].incoming)
    };
    assert_eq!(distance().await, (None, None, Some(0)));

    library.commit_file("a", "2", "two");
    library.commit_file("a", "3", "three");
    fetch(&git, false).await.unwrap();
    assert_eq!(distance().await, (None, None, Some(2)));
    let inside = sandbox.at(repo.path().join("lib"));
    inside.run(&["merge", "--quiet", "--ff-only", "origin/main"]);
    assert_eq!(distance().await, (Some(2), Some(0), Some(0)));
    repo.commit_all("newer");
    inside.run(&["checkout", "--quiet", "HEAD~1"]);
    assert_eq!(distance().await, (Some(0), Some(1), Some(1)));

    // A branch that was never fetched.
    let name = BranchName::new("elsewhere").unwrap();
    set_branch(&git, &path("lib"), Some(&name)).await.unwrap();
    assert_eq!(distance().await, (Some(0), Some(1), None));
}

#[tokio::test]
async fn content_says_what_a_removal_deletes() {
    let sandbox = Sandbox::new();
    let top = nested(&sandbox);
    top.run(&["submodule", "update", "--init", "--recursive", "--quiet"]);
    let git = top.git().await;
    let module = list(&git, false).await.unwrap()[0].path.clone();
    let inside = format!("{}/", module.display());
    assert_eq!(content(&git, &module).await.unwrap(), Default::default());

    std::fs::write(top.path().join(".git/modules/ignored"), "*.env\n").unwrap();
    let excludes = top.path().join(".git/modules/ignored");
    for directory in [inside.clone(), format!("{inside}leaf/")] {
        let excludes = excludes.to_str().unwrap();
        let repo = sandbox.at(top.path().join(&directory));
        repo.run(&["config", "core.excludesFile", excludes]);
        top.write(format!("{directory}secret.env"), "x");
    }
    let found = content(&git, &module).await.unwrap();
    assert!(found.changed.is_empty() && found.untracked.is_empty());
    let ignored: Vec<_> = found.ignored.iter().map(RepoPath::display).collect();
    assert_eq!(
        ignored,
        [
            format!("{inside}secret.env"),
            format!("{inside}leaf/secret.env")
        ]
    );
    let repo = sandbox.at(top.path().join(&inside));
    repo.run(&["checkout", "--quiet", "--detach"]);
    repo.commit_file("new.txt", "x", "on no branch");
    assert_eq!(content(&git, &module).await.unwrap().only_here, 1);
    repo.run(&["reset", "--hard", "--quiet", "HEAD~1"]);
    deinit(&git, &[module], false, false).await.unwrap();
    assert!(!top.exists(format!("{inside}secret.env")), "not kept");
}
