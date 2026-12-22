#![allow(clippy::unwrap_used)]

use std::fs;

use git_core::{
    GitErrorKind, RepoPath,
    files::{
        ArchiveFormat, ArchiveOptions, BlobData, DiskPath, SaveOptions, TreeEntryKind, archive,
        attributes, check_ignore, last_changes, list, read, read_worktree, save, tree,
        worktree_tree,
    },
    testkit::Sandbox,
    validate::Revision,
};

fn path(path: &str) -> RepoPath {
    RepoPath::try_from(path).unwrap()
}

fn head() -> Revision {
    Revision::head()
}

#[tokio::test]
async fn tree_content_and_last_changes() {
    let sandbox = Sandbox::new();
    sandbox.set_global_config("log.showRoot", "false");
    sandbox.set_global_config("diff.relative", "true");
    sandbox.set_global_config("log.diffMerges", "first-parent");
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    assert_eq!(
        tree(&git, &head(), None).await.unwrap_err().kind,
        GitErrorKind::RevisionNotFound
    );

    repo.write("dir é/deep/file", "1\n");
    repo.write("dir é/other", "1\n");
    repo.write("image.png", b"\x89PNG\r\n\x1a\n\0\0");
    repo.write("latin1.txt", b"caf\xe9\n");
    let first = repo.commit_file("a b.txt", "one\n", "one");
    let second = repo.commit_file("dir é/deep/file", "2\n", "two");
    let git = repo.git().await;

    let root = tree(&git, &head(), None).await.unwrap();
    let names: Vec<_> = root.iter().map(|entry| entry.name.as_str()).collect();
    assert_eq!(names, ["dir é", "a b.txt", "image.png", "latin1.txt"]);
    assert_eq!(root[0].kind, TreeEntryKind::Directory);
    assert_eq!((root[1].kind, root[1].size), (TreeEntryKind::File, Some(4)));
    let inside = tree(&git, &head(), Some(&path("dir é"))).await.unwrap();
    assert_eq!(inside[0].path, path("dir é/deep"));
    assert_eq!(inside[1].path, path("dir é/other"));
    let error = tree(&git, &head(), Some(&path("a b.txt"))).await;
    assert_eq!(error.unwrap_err().kind, GitErrorKind::PathNotFound);

    let changes = last_changes(&git, &head(), None).await.unwrap();
    let changed: Vec<_> = changes
        .iter()
        .map(|change| (String::from(change.path.clone()), change.oid.clone()))
        .collect();
    let expected = [
        ("a b.txt", &first),
        ("dir é", &second),
        ("image.png", &first),
        ("latin1.txt", &first),
    ]
    .map(|(name, oid)| (name.to_owned(), oid.clone()));
    assert_eq!(changed, expected);
    let changes = last_changes(&git, &head(), Some(&path("dir é")))
        .await
        .unwrap();
    assert_eq!(changes.len(), 2);
    assert_eq!(
        (&changes[0].oid, changes[0].subject.as_str()),
        (&second, "two")
    );

    let text = read(&git, &head(), &path("latin1.txt"), None)
        .await
        .unwrap();
    assert_eq!(
        text.data,
        BlobData::Text {
            text: "caf\u{fffd}\n".to_owned(),
            lossy: true
        }
    );
    let image = read(&git, &head(), &path("image.png"), None).await.unwrap();
    assert_eq!(image.mime, "image/png");
    assert!(matches!(image.data, BlobData::Binary { .. }));
    let large = read(&git, &head(), &path("a b.txt"), Some(3))
        .await
        .unwrap();
    assert_eq!((large.size, large.data), (4, BlobData::TooLarge));
    let missing = read(&git, &head(), &path("nope"), None).await.unwrap_err();
    assert_eq!(missing.kind, GitErrorKind::PathNotFound);
}

#[tokio::test]
async fn merges_and_bare_repositories() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.diverge();
    repo.try_run(&["merge", "theirs"]);
    repo.write("file.txt", "resolved\n");
    repo.stage_all();
    let merge = repo.commit("merge");
    let bare = sandbox.path().join("bare.git");
    repo.run(&["clone", "--quiet", "--bare", ".", bare.to_str().unwrap()]);
    let git = sandbox.git(bare).await;
    assert_eq!(tree(&git, &head(), None).await.unwrap().len(), 1);
    let changes = last_changes(&git, &head(), None).await.unwrap();
    assert_eq!(changes[0].oid, merge);
}

#[tokio::test]
async fn save_and_archive() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.write(
        ".gitattributes",
        "*.txt text eol=crlf\nsecret export-ignore\n",
    );
    repo.write("secret", "s");
    repo.commit_file("é.txt", "a\nb\n", "one");
    let git = repo.git().await;
    let target = DiskPath::new(sandbox.path().join("saved file")).unwrap();

    save(
        &git,
        &head(),
        &path("é.txt"),
        &target,
        &SaveOptions::default(),
    )
    .await
    .unwrap();
    assert_eq!(fs::read(target.as_path()).unwrap(), b"a\nb\n");
    let again = save(
        &git,
        &head(),
        &path("é.txt"),
        &target,
        &SaveOptions::default(),
    )
    .await;
    assert_eq!(again.unwrap_err().kind, GitErrorKind::AlreadyExists);
    let options = SaveOptions {
        filters: true,
        overwrite: true,
    };
    save(&git, &head(), &path("é.txt"), &target, &options)
        .await
        .unwrap();
    assert_eq!(fs::read(target.as_path()).unwrap(), b"a\r\nb\r\n");

    for format in [ArchiveFormat::Zip, ArchiveFormat::Tar, ArchiveFormat::TarGz] {
        let out = DiskPath::new(sandbox.path().join(format!("{format:?}"))).unwrap();
        let mut options = ArchiveOptions {
            format,
            prefix: Some("project/".to_owned()),
            ..ArchiveOptions::default()
        };
        archive(&git, &head(), &out, &options).await.unwrap();
        let bytes = fs::read(out.as_path()).unwrap();
        assert!(!bytes.is_empty());
        let exists = archive(&git, &head(), &out, &options).await.unwrap_err();
        assert_eq!(exists.kind, GitErrorKind::AlreadyExists);
        options.overwrite = true;
        options.paths = vec![path("é.txt")];
        archive(&git, &head(), &out, &options).await.unwrap();
        if format == ArchiveFormat::Tar {
            let all = fs::read(out.as_path()).unwrap();
            let has = |name: &[u8]| all.windows(name.len()).any(|window| window == name);
            assert!(has(b"project/") && !has(b"gitattributes") && !has(b"secret"));
        }
    }
    let out = DiskPath::new(sandbox.path().join("x")).unwrap();
    let options = ArchiveOptions {
        prefix: Some("../up".to_owned()),
        ..ArchiveOptions::default()
    };
    assert!(archive(&git, &head(), &out, &options).await.is_err());
    assert!(DiskPath::new("relative").is_err());
}

#[tokio::test]
async fn attributes_and_ignore_rules() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.write(".gitattributes", "*.bin binary\n*.sh text eol=lf\n");
    repo.write(".gitignore", "*.log\n!keep.log\n");
    repo.commit_file("tracked.log.txt", "x", "one");
    repo.write("forced.log", "x");
    repo.run(&["add", "--force", "forced.log"]);
    let git = repo.git().await;

    let paths = [path("a é.bin"), path("run.sh"), path("plain")];
    let found = attributes(&git, &paths, None).await.unwrap();
    assert!(
        found
            .iter()
            .any(|a| a.path == paths[0] && a.name == "binary" && a.value == "set")
    );
    assert!(
        found
            .iter()
            .any(|a| a.path == paths[1] && a.name == "eol" && a.value == "lf")
    );
    assert!(found.iter().all(|a| a.path != paths[2]));
    repo.write(".gitattributes", "");
    assert!(attributes(&git, &paths, None).await.unwrap().is_empty());
    let from_head = attributes(&git, &paths, Some(&head())).await.unwrap();
    assert_eq!(from_head, found);
    assert!(attributes(&git, &[], None).await.unwrap().is_empty());

    let mut paths = vec![
        path("x.log"),
        path("keep.log"),
        path("plain"),
        path("forced.log"),
    ];
    if cfg!(unix) {
        paths.push(path(":odd.log"));
    }
    let checks = check_ignore(&git, &paths, false).await.unwrap();
    assert_eq!(checks.len(), paths.len());
    assert!(checks[0].ignored);
    assert_eq!(checks[0].source.as_deref(), Some(".gitignore"));
    assert_eq!(
        (checks[0].line, checks[0].pattern.as_deref()),
        (Some(1), Some("*.log"))
    );
    assert!(!checks[1].ignored);
    assert_eq!(checks[1].pattern.as_deref(), Some("!keep.log"));
    assert_eq!((checks[2].ignored, &checks[2].pattern), (false, &None));
    assert!(!checks[3].ignored, "tracked");
    assert!(cfg!(windows) || checks[4].ignored && checks[4].path == paths[4]);
    assert!(check_ignore(&git, &paths, true).await.unwrap()[3].ignored);
    let none = check_ignore(&git, &[path("plain")], false).await.unwrap();
    assert!(!none[0].ignored);
}

#[tokio::test]
async fn the_worktree_as_it_is_on_disk() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.write("dir é/a b.txt", "a\n");
    repo.write("dir é/gone", "x\n");
    repo.write("kept", "committed\n");
    repo.commit_file(".gitignore", "*.log\n", "one");
    repo.delete("dir é/gone");
    repo.write("dir é/new dir/n", "n\n");
    repo.write("debug.log", "ignored\n");
    // Git stops looking at the file, its content on disk is still what is shown.
    repo.run(&["update-index", "--assume-unchanged", "kept"]);
    repo.write("kept", "on disk\n");
    let git = repo.git().await;

    let names = |entries: Vec<git_core::files::TreeEntry>| {
        entries
            .into_iter()
            .map(|entry| (entry.path.display(), entry.kind))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        names(worktree_tree(&git, None).await.unwrap()),
        [
            ("dir é".to_owned(), TreeEntryKind::Directory),
            (".gitignore".to_owned(), TreeEntryKind::File),
            ("kept".to_owned(), TreeEntryKind::File),
        ]
    );
    assert_eq!(
        names(worktree_tree(&git, Some(&path("dir é"))).await.unwrap()),
        [
            ("dir é/new dir".to_owned(), TreeEntryKind::Directory),
            ("dir é/a b.txt".to_owned(), TreeEntryKind::File),
        ]
    );
    let content = read_worktree(&git, &path("kept"), None).await.unwrap();
    assert!(matches!(content.data, BlobData::Text { text, .. } if text == "on disk\n"));
    assert_eq!(
        read_worktree(&git, &path("dir é/gone"), None)
            .await
            .unwrap_err()
            .kind,
        GitErrorKind::PathNotFound
    );

    let paths = |list: git_core::files::FileList| {
        list.paths.iter().map(RepoPath::display).collect::<Vec<_>>()
    };
    let mut here = paths(list(&git, None).await.unwrap());
    here.sort();
    assert_eq!(
        here,
        [".gitignore", "dir é/a b.txt", "dir é/new dir/n", "kept"]
    );
    assert_eq!(
        paths(list(&git, Some(&head())).await.unwrap()),
        [".gitignore", "dir é/a b.txt", "dir é/gone", "kept"]
    );
}
