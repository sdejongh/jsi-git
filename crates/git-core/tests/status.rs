#![allow(clippy::unwrap_used)]

use git_core::{
    status::{
        ChangeKind, ConflictKind, FileKind, FileStatus, Status, StatusOptions, UntrackedFiles,
        status,
    },
    testkit::{Sandbox, TestRepo},
};

async fn read(repo: &TestRepo) -> Status {
    status(&repo.git().await, &StatusOptions::default())
        .await
        .unwrap()
}

fn find<'a>(status: &'a Status, path: &str) -> &'a FileStatus {
    status
        .files
        .iter()
        .find(|file| file.path.display() == path)
        .unwrap_or_else(|| panic!("{path:?} is not in {status:?}"))
}

#[tokio::test]
async fn empty_repository() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let status = read(&repo).await;
    assert_eq!(status.branch.name.as_deref(), Some("main"));
    assert_eq!(status.branch.oid, None);
    assert_eq!(status.files, []);

    repo.write("a", "a");
    repo.stage_all();
    assert_eq!(
        find(&read(&repo).await, "a").staged,
        Some(ChangeKind::Added)
    );
}

#[tokio::test]
async fn every_kind_of_change() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    for name in ["both", "deleted", "staged deletion", "old name", "accentué"] {
        repo.write(name, format!("content of {name}\n").repeat(5));
    }
    repo.commit_all("one");
    repo.write("both", "1");
    repo.run(&["add", "both"]);
    repo.write("both", "2");
    repo.delete("deleted");
    repo.run(&["rm", "--quiet", "staged deletion"]);
    repo.run(&["mv", "old name", "new name"]);
    repo.write("accentué", "x");
    repo.write("intent", "x");
    repo.run(&["add", "--intent-to-add", "intent"]);
    repo.write("dir/untracked", "x");
    repo.write(".gitignore", "*.log\n");
    repo.write("x.log", "x");

    let options = StatusOptions {
        ignored: true,
        ..StatusOptions::default()
    };
    let status = status(&repo.git().await, &options).await.unwrap();
    let change = |path: &str| {
        let file = find(&status, path);
        (file.kind, file.staged, file.unstaged)
    };
    use ChangeKind::*;
    use FileKind::*;
    assert_eq!(change("both"), (Tracked, Some(Modified), Some(Modified)));
    assert_eq!(change("deleted"), (Tracked, None, Some(Deleted)));
    assert_eq!(change("staged deletion"), (Tracked, Some(Deleted), None));
    assert_eq!(change("new name"), (Tracked, Some(Renamed), None));
    assert_eq!(change("accentué"), (Tracked, None, Some(Modified)));
    assert_eq!(change("intent"), (Tracked, None, Some(Added)));
    assert_eq!(change("dir/untracked"), (Untracked, None, None));
    assert_eq!(change("x.log"), (Ignored, None, None));
    let original = find(&status, "new name").original_path.as_ref().unwrap();
    assert_eq!(original.display(), "old name");

    let options = StatusOptions {
        untracked: UntrackedFiles::Directories,
        ..Default::default()
    };
    let status = git_core::status::status(&repo.git().await, &options)
        .await
        .unwrap();
    find(&status, "dir/");
    let options = StatusOptions {
        untracked: UntrackedFiles::None,
        ..Default::default()
    };
    let status = git_core::status::status(&repo.git().await, &options)
        .await
        .unwrap();
    assert!(
        status
            .files
            .iter()
            .all(|file| file.kind == FileKind::Tracked)
    );
}

#[cfg(unix)]
#[tokio::test]
async fn paths_that_are_hard_to_parse() {
    use std::{ffi::OsStr, os::unix::ffi::OsStrExt};
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a\nb c", "content\n".repeat(5), "one");
    repo.run(&["mv", "a\nb c", "R100 x\ty\n"]);
    repo.write(OsStr::from_bytes(b"caf\xe9"), "x");
    let status = read(&repo).await;
    let renamed = find(&status, "R100 x\ty\n");
    assert_eq!(renamed.original_path.as_ref().unwrap().display(), "a\nb c");
    assert!(
        status
            .files
            .iter()
            .any(|file| file.path.as_bytes() == b"caf\xe9")
    );
}

#[tokio::test]
async fn upstream_and_stash() {
    let sandbox = Sandbox::new();
    let origin = sandbox.repo("origin");
    origin.commit_file("a", "1", "one");
    let repo = sandbox.clone_of(&origin, "repo");
    origin.commit_file("a", "2", "two");
    repo.run(&["fetch", "--quiet"]);
    repo.commit_file("b", "1", "local");
    repo.commit_file("b", "2", "local");
    repo.write("b", "3");
    repo.run(&["stash", "--quiet"]);
    let status = read(&repo).await;
    assert_eq!(status.branch.upstream.as_deref(), Some("origin/main"));
    assert_eq!((status.branch.ahead, status.branch.behind), (2, 1));
    assert!(!status.branch.upstream_gone);
    assert_eq!(status.stash_count, 1);

    repo.run(&["update-ref", "-d", "refs/remotes/origin/main"]);
    assert!(read(&repo).await.branch.upstream_gone);

    repo.run(&["switch", "--quiet", "--detach"]);
    let status = read(&repo).await;
    assert_eq!(status.branch.name, None);
    assert_eq!(status.branch.oid, Some(repo.rev("HEAD")));
}

#[tokio::test]
async fn conflicts() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.write("modify-delete", "x\n");
    repo.write("delete-modify", "x\n");
    repo.write("content", "x\n");
    repo.commit_all("base");
    repo.branch("theirs");
    repo.write("content", "theirs\n");
    repo.write("added", "theirs\n");
    repo.write("delete-modify", "theirs\n");
    repo.delete("modify-delete");
    repo.commit_all("theirs");
    repo.switch("main");
    repo.write("content", "ours\n");
    repo.write("added", "ours\n");
    repo.write("modify-delete", "ours\n");
    repo.delete("delete-modify");
    repo.commit_all("ours");
    assert_eq!(repo.try_run(&["merge", "theirs"]).code, 1);

    let status = read(&repo).await;
    for (path, conflict) in [
        ("content", ConflictKind::BothModified),
        ("added", ConflictKind::BothAdded),
        ("modify-delete", ConflictKind::DeletedByThem),
        ("delete-modify", ConflictKind::DeletedByUs),
    ] {
        let file = find(&status, path);
        assert_eq!(
            (file.kind, file.conflict),
            (FileKind::Conflicted, Some(conflict))
        );
    }
}

#[tokio::test]
async fn submodules() {
    let sandbox = Sandbox::new();
    let library = sandbox.repo("library");
    library.commit_file("a", "a", "one");
    let repo = sandbox.repo("repo");
    repo.run(&["submodule", "--quiet", "add", "../library", "lib"]);
    repo.commit("add a submodule");
    repo.write("lib/new", "x");
    let status = read(&repo).await;
    let change = find(&status, "lib").submodule.unwrap();
    assert!(change.has_untracked_files && !change.has_modified_files && !change.commit_changed);
}

#[tokio::test]
async fn hostile_user_config() {
    let sandbox = Sandbox::new();
    for (key, value) in [
        ("status.short", "true"),
        ("status.showUntrackedFiles", "no"),
        ("status.renames", "false"),
        ("status.relativePaths", "true"),
        ("status.branch", "false"),
        ("status.aheadBehind", "false"),
        ("color.status", "always"),
        ("column.ui", "always"),
    ] {
        sandbox.set_global_config(key, value);
    }
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "content\n".repeat(5), "one");
    repo.run(&["mv", "a", "b"]);
    repo.write("new", "x");
    let status = read(&repo).await;
    assert_eq!(find(&status, "b").staged, Some(ChangeKind::Renamed));
    assert_eq!(find(&status, "new").kind, FileKind::Untracked);
}
