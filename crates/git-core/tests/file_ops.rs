#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind, RepoPath,
    file_ops::{
        IndexFlags, RemoveOptions, flagged_files, intent_to_add, remove_paths, rename_path,
        set_assume_unchanged, set_skip_worktree,
    },
    ignore::{IgnoreFile, IgnorePattern, add_pattern, explain, ignore_file_path},
    status::{StatusOptions, status},
    testkit::{Sandbox, TestRepo},
};

fn path(value: &str) -> RepoPath {
    RepoPath::try_from(value).unwrap()
}

const FILE: &str = "-é [1] file";

fn repo(sandbox: &Sandbox) -> TestRepo {
    let repo = sandbox.repo("repo");
    repo.commit_file(FILE, "one\n", "one");
    repo
}

async fn changed(repo: &TestRepo) -> Vec<RepoPath> {
    let found = status(&repo.git().await, &StatusOptions::default())
        .await
        .unwrap();
    found.files.into_iter().map(|file| file.path).collect()
}

#[tokio::test]
async fn rename_and_remove() {
    let sandbox = Sandbox::new();
    let repo = repo(&sandbox);
    repo.commit_file("dir/a", "a\n", "a");
    let git = repo.git().await;
    let to = path("new dir/*renamed*");
    let to = if cfg!(windows) {
        path("new dir/renamed")
    } else {
        to
    };

    rename_path(&git, &path(FILE), &to, false).await.unwrap();
    assert!(repo.exists(to.display()) && !repo.exists(FILE));
    let clash = rename_path(&git, &to, &path("dir/a"), false).await;
    assert_eq!(clash.unwrap_err().kind, GitErrorKind::AlreadyExists);
    repo.write("untracked", "u");
    let untracked = rename_path(&git, &path("untracked"), &path("x"), false).await;
    assert_eq!(untracked.unwrap_err().kind, GitErrorKind::PathNotFound);
    rename_path(&git, &to, &path("dir/a"), true).await.unwrap();
    repo.commit("renamed");

    repo.write("dir/a", "changed\n");
    let dir = [path("dir")];
    let recursive = RemoveOptions {
        recursive: true,
        ..RemoveOptions::default()
    };
    let refused = remove_paths(&git, &dir, &recursive).await;
    assert_eq!(refused.unwrap_err().kind, GitErrorKind::DirtyWorktree);
    let keep = RemoveOptions {
        keep_files: true,
        ..recursive.clone()
    };
    remove_paths(&git, &dir, &keep).await.unwrap();
    assert!(repo.exists("dir/a"));
    assert_eq!(repo.run(&["ls-files"]), "");
    repo.run(&["reset", "--quiet"]);
    let force = RemoveOptions {
        force: true,
        ..recursive
    };
    remove_paths(&git, &dir, &force).await.unwrap();
    assert!(!repo.exists("dir/a"));
    remove_paths(&git, &[], &force).await.unwrap();
}

#[tokio::test]
async fn index_flags() {
    let sandbox = Sandbox::new();
    let repo = repo(&sandbox);
    repo.commit_file("b", "b\n", "b");
    let git = repo.git().await;
    let files = [path(FILE)];

    set_assume_unchanged(&git, &files, true).await.unwrap();
    set_skip_worktree(&git, &[path("b")], true).await.unwrap();
    assert_eq!(
        flagged_files(&git).await.unwrap(),
        [
            IndexFlags {
                path: path(FILE),
                assume_unchanged: true,
                skip_worktree: false,
            },
            IndexFlags {
                path: path("b"),
                assume_unchanged: false,
                skip_worktree: true,
            },
        ]
    );
    repo.write(FILE, "changed\n");
    repo.write("b", "changed\n");
    assert_eq!(changed(&repo).await, []);
    set_assume_unchanged(&git, &files, false).await.unwrap();
    set_skip_worktree(&git, &[path("b")], false).await.unwrap();
    assert_eq!(changed(&repo).await, [path(FILE), path("b")]);

    repo.write("new é", "new\n");
    intent_to_add(&git, &[path("new é")]).await.unwrap();
    assert_eq!(
        repo.run(&["diff", "--name-only", "--", "new é"])
            .lines()
            .count(),
        1
    );
    assert_eq!(repo.staged("new é"), "");
}

#[tokio::test]
async fn ignoring_files() {
    let sandbox = Sandbox::new();
    let repo = repo(&sandbox);
    let git = repo.git().await;
    let root = IgnoreFile::Gitignore { directory: None };
    let pattern = |text: &str| IgnorePattern::new(text).unwrap();

    repo.write("secret [1].txt ", "s");
    repo.write("secret 1.txt", "s");
    let exact = IgnorePattern::exact(&path("secret [1].txt ")).unwrap();
    assert!(add_pattern(&git, &root, &exact).await.unwrap());
    assert!(!add_pattern(&git, &root, &exact).await.unwrap());
    if cfg!(unix) {
        let found = explain(&git, &[path("secret [1].txt "), path("secret 1.txt")])
            .await
            .unwrap();
        assert!(found[0].ignored);
        assert!(!found[1].ignored);
    }

    repo.write("sub é/.gitignore", "*.log\r\n!keep.log");
    let sub = IgnoreFile::Gitignore {
        directory: Some(path("sub é")),
    };
    add_pattern(&git, &sub, &pattern("#x")).await.unwrap();
    assert_eq!(
        repo.read("sub é/.gitignore"),
        b"*.log\r\n!keep.log\r\n#x\r\n"
    );

    add_pattern(&git, &IgnoreFile::Exclude, &pattern("excluded"))
        .await
        .unwrap();
    add_pattern(&git, &IgnoreFile::Global, &pattern("*.global"))
        .await
        .unwrap();
    assert!(
        ignore_file_path(&git, &IgnoreFile::Global)
            .await
            .unwrap()
            .starts_with(sandbox.home())
    );

    let paths = [
        path("sub é/a.log"),
        path("sub é/keep.log"),
        path("excluded"),
        path("x.global"),
        path(FILE),
    ];
    let found = explain(&git, &paths).await.unwrap();
    let ignored: Vec<_> = found.iter().map(|one| one.ignored).collect();
    assert_eq!(ignored, [true, false, true, true, false]);
    let rule = found[0].rule.as_ref().unwrap();
    assert_eq!((rule.source.as_str(), rule.line), ("sub é/.gitignore", 1));
    assert_eq!(found[1].rule.as_ref().unwrap().pattern, "!keep.log");
    assert_eq!(found[4].rule, None);

    let custom = sandbox.path().join("my ignores é");
    sandbox.set_global_config("core.excludesFile", custom.to_str().unwrap());
    add_pattern(&git, &IgnoreFile::Global, &pattern("z"))
        .await
        .unwrap();
    assert_eq!(std::fs::read(custom).unwrap(), b"z\n");

    assert!(IgnorePattern::new("a\nb").is_err());
    let empty = sandbox.repo("empty");
    add_pattern(&empty.git().await, &IgnoreFile::Exclude, &pattern("a"))
        .await
        .unwrap();
}
