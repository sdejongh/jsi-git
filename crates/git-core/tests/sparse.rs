#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind,
    sparse::{
        BackfillOptions, Deepen, SparseOptions, add, backfill, clone_extent, deepen, disable,
        folders, preview, reapply, set, state,
    },
    testkit::{Sandbox, TestRepo},
};

fn filled(sandbox: &Sandbox) -> TestRepo {
    let repo = sandbox.repo("repo");
    for path in ["root", "dir one/a", "dossier é/b", "other/c"] {
        repo.write(path, "x");
    }
    repo.commit_all("files");
    repo
}

#[tokio::test]
async fn cone_and_pattern_modes() {
    let sandbox = Sandbox::new();
    let repo = filled(&sandbox);
    let git = repo.git().await;
    assert!(!state(&git).await.unwrap().enabled);

    set(&git, &["dir one".into()], &SparseOptions::default())
        .await
        .unwrap();
    assert!(repo.exists("root") && repo.exists("dir one/a") && !repo.exists("other/c"));
    add(&git, &["dossier é".into()]).await.unwrap();
    let current = state(&git).await.unwrap();
    assert!(current.enabled && current.cone);
    assert_eq!(current.patterns, ["dir one", "dossier é"]);
    reapply(&git, Some(true)).await.unwrap();
    assert!(state(&git).await.unwrap().sparse_index);
    reapply(&git, Some(false)).await.unwrap();

    let options = SparseOptions {
        patterns: true,
        ..SparseOptions::default()
    };
    set(&git, &["/*".into(), "!/other/".into()], &options)
        .await
        .unwrap();
    assert!(repo.exists("dir one/a") && !repo.exists("other/c"));
    let current = state(&git).await.unwrap();
    assert!(!current.cone);
    assert_eq!(current.patterns, ["/*", "!/other/"]);
    assert!(set(&git, &["a\nb".into()], &options).await.is_err());

    disable(&git).await.unwrap();
    assert!(repo.exists("other/c"));
    assert!(!state(&git).await.unwrap().enabled);
}

#[cfg(unix)]
#[tokio::test]
async fn unusual_directory_names() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.write("\"q/a", "x");
    repo.write("other/b", "x");
    repo.write("two\nlines/c", "x");
    repo.commit_all("files");
    let git = repo.git().await;
    set(&git, &["\"q".into()], &SparseOptions::default())
        .await
        .unwrap();
    assert!(repo.exists("\"q/a") && !repo.exists("other/b"));
    assert_eq!(state(&git).await.unwrap().patterns, ["\"q"]);
    // Git cannot record these.
    for name in ["two\nlines", "a\r"] {
        let error = set(&git, &[name.into()], &SparseOptions::default()).await;
        assert_eq!(error.unwrap_err().kind, GitErrorKind::InvalidInput);
    }
    assert_eq!(state(&git).await.unwrap().patterns, ["\"q"]);
}

#[tokio::test]
async fn deepen_a_shallow_clone_and_backfill_a_partial_one() {
    let sandbox = Sandbox::new();
    let origin = sandbox.repo("origin");
    origin.run(&["config", "uploadpack.allowFilter", "true"]);
    for number in 1..=4 {
        origin.commit_file("a", format!("{number}"), "change");
    }
    let url = format!("file://{}", origin.path().display());
    let root = sandbox.at(sandbox.path());
    root.run(&["clone", "--quiet", "--depth=1", &url, "shallow"]);
    let shallow = sandbox.at(sandbox.path().join("shallow"));
    let git = shallow.git().await;
    let count = || {
        shallow
            .run(&["rev-list", "--count", "HEAD"])
            .trim()
            .to_owned()
    };
    assert_eq!(count(), "1");
    let extent = clone_extent(&git).await.unwrap();
    assert!(extent.is_shallow && extent.partial.is_empty());
    deepen(&git, None, &Deepen::By { commits: 1 })
        .await
        .unwrap();
    assert_eq!(count(), "2");
    deepen(&git, None, &Deepen::Unshallow).await.unwrap();
    assert_eq!(count(), "4");
    assert_eq!(
        deepen(&git, None, &Deepen::By { commits: 0 })
            .await
            .unwrap_err()
            .kind,
        GitErrorKind::InvalidInput
    );

    root.run(&["clone", "--quiet", "--filter=blob:none", &url, "partial"]);
    let partial = sandbox.at(sandbox.path().join("partial"));
    let missing = || {
        partial
            .run(&["rev-list", "--objects", "--all", "--missing=print"])
            .lines()
            .filter(|line| line.starts_with('?'))
            .count()
    };
    assert!(missing() > 0);
    let extent = clone_extent(&partial.git().await).await.unwrap();
    assert!(!extent.is_shallow);
    assert_eq!(extent.partial[0].name, "origin");
    assert_eq!(extent.partial[0].filter.as_deref(), Some("blob:none"));
    match backfill(&partial.git().await, &BackfillOptions::default()).await {
        Ok(()) => assert_eq!(missing(), 0),
        Err(error) if error.is(GitErrorKind::Unsupported) => {
            eprintln!("skipped: {error}");
        }
        Err(error) => panic!("{error:?}"),
    }
}

fn paths(found: &[git_core::RepoPath]) -> Vec<String> {
    found.iter().map(git_core::RepoPath::display).collect()
}

#[tokio::test]
async fn preview_says_what_set_does() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    for path in [
        ".gitignore",
        "root",
        "a/x",
        "a/deep é/y",
        "a/deep é/more/z",
        "a/side/s",
        "b/x",
        "b/edited",
        "c/x",
    ] {
        repo.write(
            path,
            if path == ".gitignore" {
                "*.env\nout/\n"
            } else {
                "x"
            },
        );
    }
    repo.commit_all("files");
    let git = repo.git().await;
    let found = folders(&git).await.unwrap();
    let found: Vec<_> = found.iter().map(|f| (f.path.display(), f.files)).collect();
    let expected = [
        ("a", 4),
        ("a/deep é", 2),
        ("a/deep é/more", 1),
        ("a/side", 1),
        ("b", 2),
        ("c", 1),
    ];
    assert_eq!(
        found,
        expected.map(|(path, files)| (path.to_owned(), files))
    );

    repo.write("b/edited", "work");
    repo.write("a/side/secret.env", "s");
    repo.write("a/side/out/big", "s");
    repo.write("a/kept.env", "s");
    repo.write("c/secret.env", "s");
    repo.write("c/new", "s");
    let cone = SparseOptions::default();
    let entries = ["a/deep é".to_owned()];
    let told = preview(&git, &entries, &cone).await.unwrap();
    assert_eq!((told.total, told.kept), (9, 5));
    assert_eq!((told.leaving, told.arriving), (3, 0));
    assert_eq!(paths(&told.changed), ["b/edited"]);
    assert_eq!(paths(&told.ignored), ["a/side/out/", "a/side/secret.env"]);
    assert!(!state(&git).await.unwrap().enabled, "nothing changed");

    set(&git, &entries, &cone).await.unwrap();
    assert!(repo.exists("a/x") && repo.exists("a/deep é/more/z") && repo.exists("root"));
    assert!(!repo.exists("b/x") && repo.exists("b/edited"));
    assert!(!repo.exists("a/side"), "git deleted the ignored files");
    assert!(repo.exists("a/kept.env") && repo.exists("c/secret.env") && repo.exists("c/new"));
    let listed = repo.run(&["ls-files", "-t"]);
    let absent = listed.lines().filter(|line| line.starts_with("S ")).count();
    assert_eq!(absent, 3);

    // From there: those left out are still in the list.
    assert_eq!(folders(&git).await.unwrap().len(), 6);
    let told = preview(&git, &["b".to_owned()], &cone).await.unwrap();
    assert_eq!((told.kept, told.leaving, told.arriving), (4, 3, 1));

    let patterns = SparseOptions {
        patterns: true,
        ..SparseOptions::default()
    };
    match preview(&git, &["/*".to_owned(), "!/a/".to_owned()], &patterns).await {
        Ok(told) => {
            assert_eq!((told.kept, told.leaving, told.arriving), (5, 3, 2));
            assert!(told.ignored.is_empty());
        }
        Err(error) => assert_eq!(error.kind, GitErrorKind::Unsupported),
    }
}
