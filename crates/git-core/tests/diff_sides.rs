#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind, RepoPath,
    diff::{DiffTarget, DiffToolName, SidesOptions, configured_tool, external, sides},
    files::{BlobContent, BlobData},
    testkit::Sandbox,
    validate::Revision,
};

fn path(path: &str) -> RepoPath {
    RepoPath::try_from(path).unwrap()
}

fn text(side: &Option<BlobContent>) -> Option<&str> {
    match &side.as_ref()?.data {
        BlobData::Text { text, .. } => Some(text),
        _ => None,
    }
}

#[tokio::test]
async fn both_sides_in_every_state() {
    let sandbox = Sandbox::new();
    sandbox.set_global_config("diff.relative", "true");
    let repo = sandbox.repo("repo");
    repo.write("new é.bin", b"\0\x01");
    let git = repo.git().await;
    let read = async |target: &DiffTarget, name: &str, original: Option<&str>| {
        let original = original.map(path);
        let options = SidesOptions::default();
        sides(&git, target, &path(name), original.as_ref(), &options)
            .await
            .unwrap()
    };
    // Untracked, before the first commit.
    let found = read(&DiffTarget::Unstaged, "new é.bin", None)
        .await
        .unwrap();
    assert!(found.old.is_none());
    let new = found.new.unwrap();
    assert!(matches!(new.data, BlobData::Binary { .. }));
    assert_eq!((new.oid, new.size), (None, 2));

    repo.commit_file("a.txt", "one\n", "one");
    repo.run(&["mv", "a.txt", "b.txt"]);
    let found = read(&DiffTarget::Staged, "b.txt", Some("a.txt"))
        .await
        .unwrap();
    assert_eq!(
        (text(&found.old), text(&found.new)),
        (Some("one\n"), Some("one\n"))
    );

    repo.write("b.txt", "two\n");
    let found = read(&DiffTarget::Unstaged, "b.txt", None).await.unwrap();
    assert_eq!(
        (text(&found.old), text(&found.new)),
        (Some("one\n"), Some("two\n"))
    );
    assert!(
        read(&DiffTarget::Unstaged, "new é.bin", None)
            .await
            .is_none()
    );

    repo.delete("new é.bin");
    let commit = DiffTarget::Commit {
        revision: Revision::head(),
        parent: None,
    };
    let found = read(&commit, "a.txt", None).await.unwrap();
    assert!(found.old.is_none());
    assert_eq!(text(&found.new), Some("one\n"));

    repo.delete("b.txt");
    let found = read(&DiffTarget::Unstaged, "b.txt", None).await.unwrap();
    assert!(found.new.is_none());
}

#[cfg(unix)]
#[tokio::test]
async fn links_are_not_followed() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("link", "placeholder", "one");
    repo.delete("link");
    std::os::unix::fs::symlink("/etc/passwd", repo.path().join("link")).unwrap();
    let git = repo.git().await;
    let found = sides(
        &git,
        &DiffTarget::Unstaged,
        &path("link"),
        None,
        &SidesOptions::default(),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(text(&found.new), Some("/etc/passwd"));
}

/// The tool is a shell command of the configuration that records what it is given.
#[tokio::test]
async fn external_tool() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("é file", "one\n", "one");
    let git = repo.git().await;
    let all = DiffTarget::Unstaged;
    repo.write("é file", "two\n");

    assert_eq!(configured_tool(&git).await.unwrap(), None);
    let error = external(&git, &all, &[], None).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::Unsupported);

    let record = sandbox.path().join("record");
    let record_path = record.to_str().unwrap().replace('\\', "/");
    sandbox.set_global_config("diff.tool", "recorder");
    sandbox.set_global_config(
        "difftool.recorder.cmd",
        &format!("cat \"$LOCAL\" \"$REMOTE\" >> '{record_path}'"),
    );
    assert_eq!(
        configured_tool(&git).await.unwrap().as_deref(),
        Some("recorder")
    );
    let check = async |target: DiffTarget, expected: &str| {
        let _ = std::fs::remove_file(&record);
        external(&git, &target, &[path("é file")], None)
            .await
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(&record).unwrap(),
            expected,
            "{target:?}"
        );
    };
    check(DiffTarget::Unstaged, "one\ntwo\n").await;
    repo.stage_all();
    check(DiffTarget::Staged, "one\ntwo\n").await;
    let head = Revision::head();
    check(
        DiffTarget::Worktree {
            revision: head.clone(),
        },
        "one\ntwo\n",
    )
    .await;
    check(
        DiffTarget::Commit {
            revision: head.clone(),
            parent: None,
        },
        "one\n",
    )
    .await;
    repo.commit("two");
    check(
        DiffTarget::Commit {
            revision: head.clone(),
            parent: None,
        },
        "one\ntwo\n",
    )
    .await;
    check(
        DiffTarget::Revisions {
            from: Revision::new("HEAD~1").unwrap(),
            to: head,
            since_merge_base: true,
        },
        "one\ntwo\n",
    )
    .await;
    assert!(DiffToolName::new("--extcmd=x").is_err());
    assert!(DiffToolName::new("a b").is_err());
}
