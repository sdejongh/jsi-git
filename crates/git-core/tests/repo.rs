#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind,
    repo::{self, Head, InitOptions, ObjectFormat, OperationKind, RefFormat},
    runner::Feature,
    testkit::Sandbox,
    validate::{BranchName, Revision},
};

#[tokio::test]
async fn opens_from_any_directory_of_the_repository() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("dépôt avec espaces");
    repo.write("sub/dir/file", "x");
    for from in ["", "sub/dir", ".git", ".git/refs"] {
        let git = sandbox.git(repo.path().join(from)).await;
        let opened = repo::open(&git).await.unwrap();
        assert_eq!(
            opened.git.cwd().canonicalize().unwrap(),
            repo.path().canonicalize().unwrap()
        );
        assert!(!opened.info.is_bare);
        assert!(!opened.info.is_linked_worktree);
        assert_eq!(opened.info.ref_format, RefFormat::Files);
    }
    let error = repo::open(&sandbox.git(sandbox.path()).await)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::NotARepository);
}

#[cfg(unix)]
#[tokio::test]
async fn opens_a_path_with_line_breaks() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("a\nb\n");
    let opened = repo::open(&repo.git().await).await.unwrap();
    assert_eq!(opened.git.cwd(), repo.path());
}

#[tokio::test]
async fn opens_bare_and_linked() {
    let sandbox = Sandbox::new();
    let bare = repo::open(&sandbox.bare("bare").git().await).await.unwrap();
    assert!(bare.info.is_bare);
    assert_eq!(bare.info.worktree, None);

    let main = sandbox.repo("main");
    main.commit_file("a", "a", "one");
    main.run(&["worktree", "add", "--quiet", "../linked"]);
    let linked = repo::open(&sandbox.git(sandbox.path().join("linked")).await)
        .await
        .unwrap();
    assert!(linked.info.is_linked_worktree);
    assert_ne!(linked.git_dir, linked.common_dir);
}

#[tokio::test]
async fn init_with_options() {
    let sandbox = Sandbox::new();
    let git = sandbox.git(sandbox.path()).await;
    let options = InitOptions {
        initial_branch: Some(BranchName::new("trunk").unwrap()),
        object_format: Some(ObjectFormat::Sha256),
        ..InitOptions::default()
    };
    let created = repo::init(&git, &sandbox.path().join("new/deep"), &options)
        .await
        .unwrap();
    assert_eq!(created.info.object_format, ObjectFormat::Sha256);
    assert_eq!(
        repo::head(&created.git).await.unwrap(),
        Head::Unborn {
            branch: "trunk".to_owned()
        }
    );

    let options = InitOptions {
        bare: true,
        ..InitOptions::default()
    };
    let created = repo::init(&git, &sandbox.path().join("bare"), &options)
        .await
        .unwrap();
    assert!(created.info.is_bare);
}

#[tokio::test]
async fn scan_finds_nested_repositories() {
    let sandbox = Sandbox::new();
    let expected = vec![
        sandbox.repo("code/a").path().to_owned(),
        sandbox.repo("code/group/b").path().to_owned(),
        sandbox.bare("code/group/c.git").path().to_owned(),
    ];
    sandbox.repo("code/a/vendored");
    sandbox.repo("code/.hidden/d");
    sandbox.repo("code/1/2/3/too-deep");
    let found = repo::scan(sandbox.path().join("code"), 3).await.unwrap();
    assert_eq!(found, expected);
}

#[tokio::test]
async fn head_and_resolve() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    assert_eq!(
        repo::try_resolve(&git, &Revision::head()).await.unwrap(),
        None
    );

    let oid = repo.commit_file("a", "a", "one");
    repo.run(&["tag", "-a", "v1", "-m", "v1"]);
    let tag = Revision::new("v1").unwrap();
    assert_eq!(repo::resolve(&git, &tag).await.unwrap(), oid);
    let error = repo::resolve(&git, &Revision::new("HEAD:a").unwrap())
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::RevisionNotFound);

    repo.branch("feat/é");
    let branch = Head::Branch {
        branch: "feat/é".to_owned(),
        oid: oid.clone(),
    };
    assert_eq!(repo::head(&git).await.unwrap(), branch);
    repo.run(&["switch", "--quiet", "--detach"]);
    assert_eq!(repo::head(&git).await.unwrap(), Head::Detached { oid });
}

#[tokio::test]
async fn no_operation_in_a_quiet_repository() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    assert_eq!(repo::operations(&repo.git().await).await.unwrap(), []);
}

#[tokio::test]
async fn merge_in_progress() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.conflicting_merge();
    let operations = repo::operations(&repo.git().await).await.unwrap();
    assert_eq!(operations.len(), 1);
    assert_eq!(operations[0].kind, OperationKind::Merge);
    assert_eq!(operations[0].commits, [repo.rev("theirs")]);
}

#[tokio::test]
async fn rebase_in_progress_with_both_backends() {
    for backend in ["--merge", "--apply"] {
        let sandbox = Sandbox::new();
        let repo = sandbox.repo("repo");
        repo.diverge();
        repo.commit_file("other", "x", "second");
        let stopped = repo.rev("main~1");
        assert_ne!(repo.try_run(&["rebase", backend, "theirs"]).code, 0);
        let operations = repo::operations(&repo.git().await).await.unwrap();
        assert_eq!(operations.len(), 1, "{operations:?}");
        let rebase = &operations[0];
        assert_eq!(rebase.kind, OperationKind::Rebase);
        assert_eq!(rebase.branch.as_deref(), Some("main"));
        assert_eq!(rebase.onto, Some(repo.rev("theirs")));
        assert_eq!((rebase.step, rebase.total), (Some(1), Some(2)));
        assert_eq!(rebase.commits, [stopped]);
    }
}

#[tokio::test]
async fn cherry_pick_revert_and_am_in_progress() {
    for options in [&[][..], &["--ref-format=reftable"]] {
        let sandbox = Sandbox::new();
        let has_reftable = sandbox
            .git(sandbox.path())
            .await
            .supports(Feature::Reftable);
        if !options.is_empty() && !has_reftable {
            continue;
        }
        let repo = sandbox.init("repo", options);
        let git = repo.git().await;
        repo.diverge();
        let kind = async || {
            let operations = repo::operations(&git).await.unwrap();
            assert_eq!(operations.len(), 1, "{operations:?}");
            operations.into_iter().next().unwrap()
        };

        assert_ne!(repo.try_run(&["cherry-pick", "theirs"]).code, 0);
        let operation = kind().await;
        assert_eq!(operation.kind, OperationKind::CherryPick);
        assert_eq!(operation.commits, [repo.rev("theirs")]);
        repo.run(&["cherry-pick", "--abort"]);

        assert_ne!(repo.try_run(&["revert", "--no-edit", "main~1"]).code, 0);
        assert_eq!(kind().await.kind, OperationKind::Revert);
        repo.run(&["revert", "--abort"]);

        repo.run(&["format-patch", "--quiet", "-1", "theirs", "-o", "patches"]);
        assert_ne!(
            repo.try_run(&["am", "patches/0001-their-change.patch"])
                .code,
            0
        );
        assert_eq!(kind().await.kind, OperationKind::ApplyMailbox);
    }
}

#[tokio::test]
async fn bisect_in_progress_with_another_operation() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.diverge();
    repo.run(&["bisect", "start"]);
    assert_ne!(repo.try_run(&["merge", "theirs"]).code, 0);
    let operations = repo::operations(&repo.git().await).await.unwrap();
    let kinds: Vec<_> = operations.iter().map(|operation| operation.kind).collect();
    assert_eq!(kinds, [OperationKind::Merge, OperationKind::Bisect]);
    assert_eq!(operations[1].branch.as_deref(), Some("main"));
}
