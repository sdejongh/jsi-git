//! Restore points, checked by comparing everything observable in the repository.

#![allow(clippy::unwrap_used)] // Helpers are tests too, but clippy does not know.

use std::{collections::BTreeMap, fs, path::Path};

use git_core::{
    GitErrorKind, RepoPath, Result,
    runner::Feature,
    testkit::{Sandbox, TestRepo},
    undo::{self, AtRisk, SnapshotRequest, UncoveredReason, UndoConflict, UndoId, UndoOutcome},
    validate::Revision,
};

/// Everything a restore must bring back.
#[derive(Debug, PartialEq, Eq, Clone)]
struct Observed {
    head: String,
    refs: String,
    stashes: String,
    /// Of the branches and remotes, sorted.
    config: Vec<String>,
    index: String,
    status: String,
    operation: BTreeMap<String, Vec<u8>>,
    /// Content, with the permissions or `link` as a prefix.
    files: BTreeMap<String, Vec<u8>>,
}

fn observe(repo: &TestRepo) -> Observed {
    let git_dir = repo.run(&["rev-parse", "--path-format=absolute", "--git-dir"]);
    let git_dir = Path::new(git_dir.trim_end());
    let mut operation = BTreeMap::new();
    for name in [
        "MERGE_HEAD",
        "MERGE_MSG",
        "MERGE_MODE",
        "SQUASH_MSG",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "REBASE_HEAD",
        "AUTO_MERGE",
        "rebase-merge",
        "rebase-apply",
        "sequencer",
        "BISECT_FIRST_PARENT",
        "BISECT_LOG",
        "BISECT_START",
        "MERGE_LABELS",
    ] {
        read_tree(&git_dir.join(name), name, &mut operation);
    }
    let mut files = BTreeMap::new();
    read_tree(repo.path(), "", &mut files);
    Observed {
        head: repo.try_run(&["symbolic-ref", "-q", "HEAD"]).stdout
            + &repo
                .try_run(&["rev-parse", "-q", "--verify", "HEAD"])
                .stdout,
        refs: repo
            .run(&[
                "for-each-ref",
                "--format=%(refname) %(objectname) %(symref)",
            ])
            .lines()
            .filter(|line| !line.starts_with("refs/jsi-git/"))
            .map(|line| format!("{line}\n"))
            .collect(),
        stashes: repo.run(&["stash", "list", "--format=%H %gs"]),
        config: {
            let output =
                repo.try_run(&["config", "--local", "--get-regexp", r"^(branch|remote)\."]);
            let mut lines: Vec<String> = output.stdout.lines().map(str::to_owned).collect();
            lines.sort();
            lines
        },
        index: repo.run(&["ls-files", "--stage", "-v", "-z"]),
        status: repo.run(&["status", "--porcelain=v2", "-z", "--untracked-files=all"]),
        operation,
        files,
    }
}

fn read_tree(path: &Path, name: &str, found: &mut BTreeMap<String, Vec<u8>>) {
    let Ok(data) = path.symlink_metadata() else {
        return;
    };
    if data.is_symlink() {
        let target = fs::read_link(path).unwrap();
        found.insert(
            name.to_owned(),
            format!("link {}", target.display()).into_bytes(),
        );
    } else if data.is_dir() {
        for entry in fs::read_dir(path).unwrap().flatten() {
            let child = entry.file_name().to_string_lossy().into_owned();
            if child == ".git" {
                continue;
            }
            let child = if name.is_empty() {
                child
            } else {
                format!("{name}/{child}")
            };
            read_tree(&entry.path(), &child, found);
        }
    } else {
        #[cfg(unix)]
        let mode = std::os::unix::fs::MetadataExt::mode(&data);
        #[cfg(not(unix))]
        let mode = 0;
        let mut content = format!("{mode:o} ").into_bytes();
        content.extend(fs::read(path).unwrap());
        found.insert(name.to_owned(), content);
    }
}

fn path(path: &str) -> RepoPath {
    RepoPath::new(path).unwrap()
}

/// Runs an operation with a restore point.
async fn protect(repo: &TestRepo, request: SnapshotRequest, operation: impl Fn()) -> UndoId {
    let git = repo.git().await;
    let ((), id) = undo::protect(&git, request, async || {
        operation();
        Ok(())
    })
    .await
    .unwrap();
    id.expect("the operation changed something")
}

async fn undo_id(repo: &TestRepo, id: &UndoId, force: bool) -> UndoId {
    match undo::undo(&repo.git().await, id, force).await.unwrap() {
        UndoOutcome::Done { redo } => redo.expect("the undo changed something"),
        UndoOutcome::ChangedSince { conflicts } => panic!("unexpected conflicts: {conflicts:?}"),
    }
}

async fn conflicts(repo: &TestRepo, id: &UndoId) -> Vec<UndoConflict> {
    match undo::undo(&repo.git().await, id, false).await.unwrap() {
        UndoOutcome::ChangedSince { conflicts } => conflicts,
        UndoOutcome::Done { .. } => panic!("the undo should have been refused"),
    }
}

/// Checks undo, redo, then undo again.
async fn round_trip(repo: &TestRepo, request: SnapshotRequest, operation: impl Fn()) {
    let before = observe(repo);
    let id = protect(repo, request, operation).await;
    let after = observe(repo);
    assert_ne!(before, after);

    let redo = undo_id(repo, &id, false).await;
    assert_eq!(observe(repo), before, "after the undo");
    let again = undo_id(repo, &redo, false).await;
    assert_eq!(observe(repo), after, "after the redo");
    undo_id(repo, &again, false).await;
    assert_eq!(observe(repo), before, "after the second undo");
    repo.run(&["fsck", "--no-dangling", "--strict"]);
}

/// A repository with every kind of change.
fn busy(sandbox: &Sandbox) -> TestRepo {
    let repo = sandbox.repo("work");
    repo.write(".gitignore", "*.log\nignored/\n");
    repo.write("clean.txt", "clean\n");
    repo.write("both.txt", "one\n");
    repo.write("deleted.txt", "deleted\n");
    repo.write("staged-deleted.txt", "staged deleted\n");
    repo.write("dir/nested/file.txt", "nested\n");
    repo.write("script.sh", "#!/bin/sh\n");
    repo.commit_all("first");
    repo.commit_file("clean.txt", "clean, second version\n", "second");

    repo.write("both.txt", "staged\n");
    repo.write("new-staged.txt", "new\n");
    repo.write("staged-then-gone.txt", "gone\n");
    repo.run(&["rm", "--quiet", "staged-deleted.txt"]);
    repo.run(&["add", "both.txt", "new-staged.txt", "staged-then-gone.txt"]);
    repo.write("both.txt", "staged\nand modified\r\nmixed line endings");
    repo.delete("deleted.txt");
    repo.delete("staged-then-gone.txt");
    repo.write("untracked.txt", "untracked\n");
    repo.write("untracked dir/é.txt", "odd\n");
    repo.write("untracked dir/empty", "");
    repo.write("intended.txt", "later\n");
    repo.run(&["add", "--intent-to-add", "intended.txt"]);
    repo.write("trace.log", "ignored\n");
    repo.write("ignored/file", "ignored\n");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |name: &str, mode| {
            let mode = fs::Permissions::from_mode(mode);
            fs::set_permissions(repo.path().join(name), mode).unwrap();
        };
        mode("script.sh", 0o755);
        mode("untracked.txt", 0o600);
        repo.write("line\nbreak \"quoted\" back\\slash.txt", "odd\n");
        std::os::unix::fs::symlink("nowhere/at all", repo.path().join("link")).unwrap();
        fs::remove_file(repo.path().join("dir/nested/file.txt")).unwrap();
        std::os::unix::fs::symlink("../..", repo.path().join("dir/nested/file.txt")).unwrap();
    }
    repo
}

fn reset(repo: &TestRepo, target: &str) {
    repo.run(&["reset", "--quiet", "--hard", target]);
}

#[tokio::test]
async fn reset_hard_in_a_busy_repository() {
    let sandbox = Sandbox::new();
    let repo = busy(&sandbox);
    round_trip(&repo, SnapshotRequest::worktree("reset"), || {
        reset(&repo, "HEAD~1");
    })
    .await;
    assert_eq!(repo.read("trace.log"), b"ignored\n");
}

#[tokio::test]
async fn clean_and_reset_everything() {
    let sandbox = Sandbox::new();
    let repo = busy(&sandbox);
    let request = SnapshotRequest::worktree("clean").at_risk(AtRisk::Everything);
    round_trip(&repo, request, || {
        reset(&repo, "HEAD");
        repo.run(&["clean", "--quiet", "-fd"]);
    })
    .await;
}

#[tokio::test]
async fn ignored_files_are_saved_on_request() {
    let sandbox = Sandbox::new();
    let repo = busy(&sandbox);
    let request = SnapshotRequest::worktree("clean")
        .at_risk(AtRisk::Everything)
        .with_ignored([path("trace.log"), path("ignored/")]);
    round_trip(&repo, request, || {
        repo.run(&["clean", "--quiet", "-fdx"]);
    })
    .await;
    assert_eq!(repo.read("ignored/file"), b"ignored\n");
}

#[tokio::test]
async fn only_the_effects_are_reverted() {
    let sandbox = Sandbox::new();
    let repo = busy(&sandbox);
    let id = protect(&repo, SnapshotRequest::worktree("discard"), || {
        repo.run(&["checkout", "--quiet", "--", "both.txt"]);
    })
    .await;
    // Unrelated work, done since
    repo.write("untracked.txt", "newer\n");
    repo.write("another.txt", "another\n");
    repo.write("clean.txt", "newer\n");
    repo.run(&["add", "clean.txt"]);
    let index = observe(&repo).index;

    undo_id(&repo, &id, false).await;
    assert_eq!(
        repo.read("both.txt"),
        b"staged\nand modified\r\nmixed line endings"
    );
    assert_eq!(repo.read("untracked.txt"), b"newer\n");
    assert_eq!(repo.read("another.txt"), b"another\n");
    assert_eq!(observe(&repo).index, index);
}

#[tokio::test]
async fn entries_staged_since_are_kept() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.commit_file("a.txt", "a\n", "first");
    repo.write("a.txt", "a staged\n");
    repo.stage_all();
    let id = protect(&repo, SnapshotRequest::worktree("reset"), || {
        reset(&repo, "HEAD");
    })
    .await;
    repo.write("b.txt", "b\n");
    repo.stage_all();

    undo_id(&repo, &id, false).await;
    assert_eq!(repo.staged("a.txt"), "a staged\n");
    assert_eq!(repo.staged("b.txt"), "b\n");
    assert_eq!(repo.read("a.txt"), b"a staged\n");
}

#[tokio::test]
async fn a_file_changed_since_stops_the_undo() {
    let sandbox = Sandbox::new();
    let repo = busy(&sandbox);
    let id = protect(&repo, SnapshotRequest::worktree("reset"), || {
        reset(&repo, "HEAD");
    })
    .await;
    repo.write("both.txt", "edited since\n");
    let before = observe(&repo);

    let expected = [UndoConflict::File {
        path: path("both.txt"),
    }];
    assert_eq!(conflicts(&repo, &id).await, expected);
    assert_eq!(observe(&repo), before, "a refused undo changes nothing");
    let preview = undo::preview(&repo.git().await, &id).await.unwrap();
    assert_eq!(preview.conflicts, expected);
    assert!(preview.written.contains(&path("both.txt")));
    assert_eq!(observe(&repo), before, "neither does a preview");

    // Even when forced, the edit can be found again.
    let redo = undo_id(&repo, &id, true).await;
    assert_eq!(
        repo.read("both.txt"),
        b"staged\nand modified\r\nmixed line endings"
    );
    undo_id(&repo, &redo, false).await;
    assert_eq!(observe(&repo), before);
}

#[tokio::test]
async fn a_file_created_since_is_not_overwritten() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.commit_file(".gitignore", "", "first");
    repo.write("notes", "old\n");
    let request = SnapshotRequest::worktree("clean").at_risk(AtRisk::Everything);
    let id = protect(&repo, request, || {
        repo.run(&["clean", "--quiet", "-fd"]);
    })
    .await;
    // Ignored, so it would not be seen in a status.
    repo.write(".gitignore", "notes\n");
    repo.write("notes", "new\n");

    let expected = [UndoConflict::File {
        path: path("notes"),
    }];
    assert_eq!(conflicts(&repo, &id).await, expected);
    let redo = undo_id(&repo, &id, true).await;
    assert_eq!(repo.read("notes"), b"old\n");
    undo_id(&repo, &redo, false).await;
    assert_eq!(repo.read("notes"), b"new\n");
}

/// Undoing must not delete a file only because it was ignored before the operation.
#[tokio::test]
async fn a_file_that_was_ignored_before_is_never_deleted() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.commit_file("a.txt", "a\n", "first");
    repo.write(".gitignore", ".env\n");
    repo.stage_all();
    repo.write(".env", "secret\n");
    let id = protect(&repo, SnapshotRequest::worktree("reset"), || {
        reset(&repo, "HEAD");
    })
    .await;
    assert!(repo.run(&["status", "--porcelain"]).contains("?? .env"));

    undo_id(&repo, &id, false).await;
    assert_eq!(repo.read(".env"), b"secret\n");
    assert_eq!(repo.read(".gitignore"), b".env\n");
}

#[tokio::test]
async fn obstacles_are_not_removed() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.commit_file(".gitignore", "*.log\n", "first");
    repo.write("thing", "a file\n");
    let request = SnapshotRequest::worktree("clean").at_risk(AtRisk::Everything);
    let id = protect(&repo, request, || {
        repo.run(&["clean", "--quiet", "-fd"]);
    })
    .await;
    repo.write("thing/precious.log", "ignored\n");

    for force in [false, true] {
        let error = undo::undo(&repo.git().await, &id, force).await.unwrap_err();
        assert_eq!(error.kind, GitErrorKind::DirtyWorktree, "{error:?}");
        assert_eq!(repo.read("thing/precious.log"), b"ignored\n");
    }
    // Empty directories do not count.
    repo.delete("thing/precious.log");
    undo_id(&repo, &id, false).await;
    assert_eq!(repo.read("thing"), b"a file\n");
}

#[tokio::test]
async fn files_and_directories_change_places() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.commit_file("thing", "a file\n", "file");
    repo.delete("thing");
    repo.commit_file("thing/inside", "in a directory\n", "directory");
    repo.write("thing/inside", "modified\n");
    round_trip(&repo, SnapshotRequest::worktree("reset"), || {
        reset(&repo, "HEAD~1");
    })
    .await;
}

#[tokio::test]
async fn empty_repository() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.write("a.txt", "a\n");
    round_trip(&repo, SnapshotRequest::worktree("commit"), || {
        repo.commit_all("first");
    })
    .await;
    // With an index
    repo.stage_all();
    round_trip(&repo, SnapshotRequest::worktree("unstage"), || {
        repo.run(&["rm", "--quiet", "--cached", "a.txt"]);
    })
    .await;
    // Without any file
    let empty = sandbox.repo("empty");
    let git = empty.git().await;
    let request = SnapshotRequest::worktree("nothing");
    let (value, id) = undo::protect(&git, request, async || Ok(42)).await.unwrap();
    assert_eq!((value, id), (42, None));
    assert!(undo::history(&git).await.unwrap().entries.is_empty());
}

#[tokio::test]
async fn detached_head() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.commit_file("clean.txt", "one\n", "first");
    repo.commit_file("clean.txt", "two\n", "second");
    repo.run(&["switch", "--quiet", "--detach", "HEAD~1"]);
    repo.commit_file("only-here.txt", "only here\n", "not on a branch");
    repo.write("clean.txt", "modified\n");
    round_trip(&repo, SnapshotRequest::worktree("reset"), || {
        reset(&repo, "main");
    })
    .await;
    round_trip(&repo, SnapshotRequest::worktree("switch"), || {
        repo.run(&["switch", "--quiet", "--force", "main"]);
    })
    .await;
}

#[tokio::test]
async fn deleted_branch() {
    let sandbox = Sandbox::new();
    let origin = sandbox.bare("origin.git");
    let repo = sandbox.repo("work");
    repo.commit_file("a.txt", "a\n", "first");
    repo.run(&["remote", "add", "origin", origin.path().to_str().unwrap()]);
    repo.branch("topic/one");
    let tip = repo.commit_file("b.txt", "b\n", "only on this branch");
    repo.run(&["push", "--quiet", "--set-upstream", "origin", "topic/one"]);
    repo.run(&["config", "branch.topic/one.description", "- several\nlines"]);
    repo.run(&["push", "--quiet", "origin", "--delete", "topic/one"]);
    repo.switch("main");

    let request = SnapshotRequest::refs("branchDelete", ["refs/heads/topic/one"]);
    round_trip(&repo, request.clone().detail("topic/one"), || {
        repo.run(&["branch", "--quiet", "-D", "topic/one"]);
    })
    .await;

    // The commit survives an aggressive cleaning.
    let id = protect(&repo, request, || {
        repo.run(&["branch", "--quiet", "-D", "topic/one"]);
    })
    .await;
    repo.run(&["reflog", "expire", "--expire=now", "--all"]);
    repo.run(&["gc", "--quiet", "--prune=now"]);
    // Files are not part of this restore point.
    repo.write("a.txt", "work in progress\n");
    undo_id(&repo, &id, false).await;
    assert_eq!(repo.rev("topic/one"), tip);
    assert_eq!(repo.read("a.txt"), b"work in progress\n");
}

#[tokio::test]
async fn removed_remote() {
    let sandbox = Sandbox::new();
    let origin = sandbox.bare("origin.git");
    let repo = sandbox.repo("work");
    repo.commit_file("a.txt", "a\n", "first");
    for name in ["origin", "other"] {
        repo.run(&["remote", "add", name, origin.path().to_str().unwrap()]);
        repo.run(&["push", "--quiet", "--set-upstream", name, "main"]);
    }
    repo.run(&[
        "config",
        "--add",
        "remote.other.fetch",
        "+refs/pull/*:refs/pull/*",
    ]);
    let request = SnapshotRequest::refs("remoteRemove", ["refs/remotes/other/", "refs/heads/"]);
    round_trip(&repo, request, || {
        repo.run(&["remote", "remove", "other"]);
    })
    .await;
}

#[tokio::test]
async fn discarded_restore_point() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.commit_file("a.txt", "a\n", "first");
    let git = repo.git().await;
    let request = SnapshotRequest::worktree("fetch");
    let id = undo::snapshot(&git, request).await.unwrap();
    undo::discard(&git, &id).await.unwrap();
    assert!(undo::history(&git).await.unwrap().entries.is_empty());
    assert_eq!(repo.run(&["for-each-ref", "refs/jsi-git"]), "");
}

#[tokio::test]
async fn moved_refs_stop_the_undo() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.commit_file("a.txt", "a\n", "first");
    repo.commit_file("a.txt", "b\n", "second");
    let id = protect(&repo, SnapshotRequest::worktree("reset"), || {
        reset(&repo, "HEAD~1");
    })
    .await;
    let since = repo.commit_file("c.txt", "c\n", "since");
    let expected = [UndoConflict::Ref {
        name: "refs/heads/main".to_owned(),
    }];
    assert_eq!(conflicts(&repo, &id).await, expected);
    assert_eq!(repo.rev("HEAD"), since);

    let redo = undo_id(&repo, &id, true).await;
    assert_eq!(repo.run(&["log", "--format=%s"]), "second\nfirst\n");
    undo_id(&repo, &redo, false).await;
    assert_eq!(repo.rev("HEAD"), since);
    assert_eq!(repo.read("c.txt"), b"c\n");
}

#[tokio::test]
async fn annotated_tags() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.commit_file("a.txt", "a\n", "first");
    repo.run(&["tag", "-a", "v1", "-m", "Version 1"]);
    repo.run(&["tag", "v1-light"]);
    let id = protect(
        &repo,
        SnapshotRequest::refs("tagDelete", ["refs/tags/"]),
        || {
            repo.run(&["tag", "-d", "v1", "v1-light"]);
        },
    )
    .await;
    repo.run(&["gc", "--quiet", "--prune=now"]);
    undo_id(&repo, &id, false).await;
    assert_eq!(repo.run(&["cat-file", "-t", "v1"]), "tag\n");
    assert_eq!(repo.run(&["tag", "--list"]), "v1\nv1-light\n");
}

#[tokio::test]
async fn stashes_keep_their_order() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.commit_file("a.txt", "a\n", "first");
    for name in ["one", "two", "three"] {
        repo.write("a.txt", name);
        repo.run(&["stash", "push", "--quiet", "-m", name]);
    }
    let request = SnapshotRequest::worktree("stashDrop").with_refs(["refs/stash"]);
    round_trip(&repo, request.clone(), || {
        repo.run(&["stash", "drop", "--quiet", "stash@{1}"]);
    })
    .await;
    round_trip(&repo, request.clone(), || {
        repo.run(&["stash", "pop", "--quiet"]);
    })
    .await;
    round_trip(&repo, request, || {
        repo.run(&["stash", "clear"]);
    })
    .await;
}

#[tokio::test]
async fn during_a_conflict() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.conflicting_merge();
    repo.write("file.txt", "half <<<< resolved\n");
    repo.write("untracked.txt", "untracked\n");
    assert!(observe(&repo).operation.contains_key("MERGE_HEAD"));
    round_trip(&repo, SnapshotRequest::worktree("mergeAbort"), || {
        repo.run(&["merge", "--abort"]);
    })
    .await;
    // The merge can still be concluded.
    repo.write("file.txt", "resolved\n");
    repo.commit_all("merged");
    assert_eq!(
        repo.run(&["log", "-1", "--format=%P"]).split(' ').count(),
        2
    );
}

#[tokio::test]
async fn during_a_rebase() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.diverge();
    assert_ne!(repo.try_run(&["rebase", "theirs"]).code, 0);
    repo.write("file.txt", "half resolved\n");
    assert!(observe(&repo).operation.contains_key("rebase-merge/onto"));
    let request = SnapshotRequest::worktree("rebaseAbort").with_refs(["refs/heads/"]);
    round_trip(&repo, request, || {
        repo.run(&["rebase", "--abort"]);
    })
    .await;
    repo.write("file.txt", "resolved\n");
    repo.stage_all();
    repo.run(&["rebase", "--continue"]);
    assert_eq!(repo.run(&["symbolic-ref", "HEAD"]), "refs/heads/main\n");
}

#[tokio::test]
async fn during_a_bisection() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    for number in 1..=6 {
        repo.commit_file("a.txt", number.to_string(), "next");
    }
    repo.run(&["bisect", "start", "--first-parent", "HEAD", "HEAD~5"]);
    let request = SnapshotRequest::worktree("bisectReset").with_refs(["refs/bisect/"]);
    round_trip(&repo, request, || {
        repo.run(&["bisect", "reset"]);
    })
    .await;
    assert!(repo.run(&["bisect", "bad"]).contains("Bisecting"));
}

/// Git only warns about it. It must not be missed because of a new wording.
#[cfg(unix)]
#[tokio::test]
async fn unreadable_directories_are_noticed() {
    use std::os::unix::fs::PermissionsExt as _;

    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.commit_file("a.txt", "a\n", "first");
    repo.write("closed/b.txt", "b\n");
    let closed = repo.path().join("closed");
    let set_mode = |mode| fs::set_permissions(&closed, fs::Permissions::from_mode(mode)).unwrap();
    set_mode(0o300);
    if fs::read_dir(&closed).is_ok() {
        set_mode(0o700);
        eprintln!("skipped: nothing is unreadable for root");
        return;
    }
    let git = repo.git().await;
    let request = SnapshotRequest::worktree("clean").at_risk(AtRisk::Everything);
    let error = undo::snapshot(&git, request).await.unwrap_err();
    set_mode(0o700);
    assert_eq!(error.kind, GitErrorKind::Unsupported);
    assert!(error.message.contains("closed"), "{error}");
}

#[tokio::test]
async fn an_operation_in_several_steps_is_undone_as_a_whole() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.diverge();
    let before = observe(&repo);
    let id = protect(&repo, SnapshotRequest::worktree("rebase"), || {
        assert_ne!(repo.try_run(&["rebase", "theirs"]).code, 0);
    })
    .await;
    repo.write("file.txt", "resolved\n");
    repo.stage_all();
    repo.run(&["rebase", "--continue"]);
    let git = repo.git().await;
    assert_eq!(undo::finish(&git, &id).await.unwrap(), Some(id.clone()));
    undo_id(&repo, &id, false).await;
    assert_eq!(observe(&repo), before);
}

#[tokio::test]
async fn a_failed_operation_can_be_undone() {
    let sandbox = Sandbox::new();
    let repo = busy(&sandbox);
    let before = observe(&repo);
    let git = repo.git().await;
    let result: Result<((), _)> =
        undo::protect(&git, SnapshotRequest::worktree("reset"), async || {
            reset(&repo, "HEAD");
            Err(git_core::GitError::invalid("failed in the middle"))
        })
        .await;
    assert!(result.is_err());
    let entry = undo::history(&git).await.unwrap().undo.unwrap();
    assert!(entry.finished);
    undo_id(&repo, &entry.id, false).await;
    assert_eq!(observe(&repo), before);
}

#[tokio::test]
async fn an_interrupted_operation_needs_a_confirmation() {
    let sandbox = Sandbox::new();
    let repo = busy(&sandbox);
    let before = observe(&repo);
    let git = repo.git().await;
    let id = undo::snapshot(&git, SnapshotRequest::worktree("reset"))
        .await
        .unwrap();
    reset(&repo, "HEAD~1");
    // The app stops here.
    let entry = undo::history(&git).await.unwrap().undo.unwrap();
    assert!(!entry.finished);
    repo.write("created-since.txt", "created since\n");
    assert_eq!(conflicts(&repo, &id).await[0], UndoConflict::Unfinished);
    undo_id(&repo, &id, true).await;
    assert_eq!(repo.read("created-since.txt"), b"created since\n");
    repo.delete("created-since.txt");
    assert_eq!(observe(&repo), before);
}

#[tokio::test]
async fn what_cannot_be_saved_stops_the_operation() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.commit_file("a.txt", "a\n", "first");
    repo.write("a.txt", "a large file\n");
    let nested = repo.path().join("nested");
    fs::create_dir(&nested).unwrap();
    let nested = sandbox.at(nested);
    nested.run(&["init", "--quiet"]);
    nested.write("b.txt", "b\n");
    let git = repo.git().await;

    let refused = async |request: SnapshotRequest| {
        let mut started = false;
        let result = undo::protect(&git, request, async || {
            started = true;
            Ok(())
        })
        .await;
        assert!(!started);
        let error = result.unwrap_err();
        assert_eq!(error.kind, GitErrorKind::Unsupported);
        error.message
    };
    let everything = SnapshotRequest::worktree("clean").at_risk(AtRisk::Everything);
    assert!(refused(everything).await.contains("nested/"));
    // Checking out a revision only matters if it needs this place.
    let checkout = AtRisk::Checkout(Revision::head());
    let id = undo::snapshot(&git, SnapshotRequest::worktree("reset").at_risk(checkout))
        .await
        .unwrap();
    undo::discard(&git, &id).await.unwrap();
    let tree = |entry: String| {
        let tree = repo.run_with_stdin(&["mktree"], entry.as_bytes());
        tree.trim().to_owned()
    };
    let blob = repo.rev("HEAD:a.txt");
    let with_file = tree(format!("100644 blob {blob}\tnested\n"));
    let with_directory = tree(format!("040000 tree {with_file}\tnested\n"));
    for tree in [with_file, with_directory] {
        let checkout = AtRisk::Checkout(Revision::new(tree).unwrap());
        let request = SnapshotRequest::worktree("reset").at_risk(checkout);
        assert!(refused(request).await.contains("nested/"));
    }
    let paths = AtRisk::Paths(vec![path("nested/b.txt")]);
    refused(SnapshotRequest::worktree("discard").at_risk(paths)).await;
    let mut limited = SnapshotRequest::worktree("reset");
    limited.max_bytes = 5;
    assert!(refused(limited).await.contains("a.txt"));

    // It does not matter if the operation cannot touch it.
    let id = protect(&repo, SnapshotRequest::worktree("reset"), || {
        reset(&repo, "HEAD");
    })
    .await;
    let entry = undo::history(&git).await.unwrap().entries.remove(0);
    assert_eq!(entry.uncovered[0].reason, UncoveredReason::NestedRepository);
    undo_id(&repo, &id, false).await;
    assert_eq!(repo.read("a.txt"), b"a large file\n");
    assert_eq!(nested.read("b.txt"), b"b\n");
}

#[tokio::test]
async fn files_hidden_by_flags_are_saved() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.write("assumed.txt", "a\n");
    repo.write("skipped.txt", "s\n");
    repo.commit_all("first");
    repo.write("assumed.txt", "a2\n");
    repo.write("skipped.txt", "s2\n");
    repo.commit_all("second");
    repo.run(&["update-index", "--assume-unchanged", "assumed.txt"]);
    repo.run(&["update-index", "--skip-worktree", "skipped.txt"]);
    repo.write("assumed.txt", "local\n");
    repo.write("skipped.txt", "local\n");
    round_trip(&repo, SnapshotRequest::worktree("discard"), || {
        repo.run(&["update-index", "--no-assume-unchanged", "assumed.txt"]);
        repo.run(&["update-index", "--no-skip-worktree", "skipped.txt"]);
        reset(&repo, "HEAD~1");
    })
    .await;
}

#[tokio::test]
async fn line_endings_are_not_converted() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.write(".gitattributes", "*.txt text eol=lf\n");
    repo.commit_file("a.txt", "one\ntwo\n", "first");
    repo.write("a.txt", "one\r\ntwo\nthree\r\n");
    round_trip(&repo, SnapshotRequest::worktree("discard"), || {
        reset(&repo, "HEAD");
    })
    .await;
}

/// Git trusts the times in the index. A file modified just after being staged must still be seen as
/// modified once the index was saved and restored.
#[tokio::test]
async fn files_modified_right_after_staging() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.commit_file("a.txt", "0\n", "first");
    for _ in 0..5 {
        repo.write("a.txt", "1\n");
        repo.stage_all();
        repo.write("a.txt", "2\n");
        let before = observe(&repo);
        let id = protect(&repo, SnapshotRequest::worktree("reset"), || {
            reset(&repo, "HEAD");
        })
        .await;
        undo_id(&repo, &id, false).await;
        assert_eq!(observe(&repo), before);
        repo.run(&["reset", "--quiet"]);
    }
}

#[tokio::test]
async fn split_and_sparse_indexes() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.write("in/a.txt", "a\n");
    repo.write("out/b.txt", "b\n");
    repo.commit_all("first");
    repo.run(&["update-index", "--split-index"]);
    repo.write("in/a.txt", "modified\n");
    round_trip(&repo, SnapshotRequest::worktree("reset"), || {
        repo.run(&["rm", "--quiet", "--cached", "-r", "."]);
    })
    .await;

    repo.run(&["reset", "--quiet", "--hard"]);
    repo.run(&["sparse-checkout", "set", "--sparse-index", "in"]);
    assert!(!repo.exists("out/b.txt"));
    repo.write("in/a.txt", "modified\n");
    round_trip(&repo, SnapshotRequest::worktree("reset"), || {
        reset(&repo, "HEAD");
    })
    .await;
    assert!(!repo.exists("out/b.txt"));
}

#[tokio::test]
async fn other_formats() {
    let sandbox = Sandbox::new();
    let mut options = vec![vec!["--object-format=sha256"]];
    if sandbox
        .git(sandbox.path())
        .await
        .supports(Feature::Reftable)
    {
        options.push(vec!["--ref-format=reftable"]);
    }
    for (number, options) in options.iter().enumerate() {
        let repo = sandbox.init(&format!("work-{number}"), options);
        repo.conflicting_merge();
        round_trip(&repo, SnapshotRequest::worktree("mergeAbort"), || {
            repo.run(&["merge", "--abort"]);
        })
        .await;
        repo.run(&["merge", "--abort"]);
        assert_ne!(repo.try_run(&["cherry-pick", "theirs"]).code, 0);
        let cherry_pick = repo.rev("CHERRY_PICK_HEAD");
        round_trip(&repo, SnapshotRequest::worktree("cherryPickAbort"), || {
            repo.run(&["cherry-pick", "--abort"]);
        })
        .await;
        assert_eq!(repo.rev("CHERRY_PICK_HEAD"), cherry_pick);
    }
}

#[tokio::test]
async fn linked_worktrees_are_separate() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.commit_file("a.txt", "a\n", "first");
    repo.run(&["branch", "topic"]);
    let other = sandbox.path().join("other");
    repo.run(&[
        "worktree",
        "add",
        "--quiet",
        other.to_str().unwrap(),
        "topic",
    ]);
    let other = sandbox.at(other);
    other.write("a.txt", "modified in the other\n");
    let id = protect(&other, SnapshotRequest::worktree("reset"), || {
        reset(&other, "HEAD");
    })
    .await;

    let git = repo.git().await;
    assert!(undo::history(&git).await.unwrap().entries.is_empty());
    let error = undo::undo(&git, &id, true).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::InvalidInput);
    undo_id(&other, &id, false).await;
    assert_eq!(other.read("a.txt"), b"modified in the other\n");

    // A branch that another worktree now uses must not move.
    repo.run(&["branch", "moving"]);
    let request = SnapshotRequest::refs("branchReset", ["refs/heads/moving"]);
    repo.commit_file("b.txt", "b\n", "second");
    let id = protect(&repo, request, || {
        repo.run(&["branch", "--quiet", "--force", "moving", "main"]);
    })
    .await;
    other.run(&["switch", "--quiet", "--force", "moving"]);
    let error = undo::undo(&git, &id, true).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::BranchCheckedOut);
}

#[tokio::test]
async fn bare_repository() {
    let sandbox = Sandbox::new();
    let origin = sandbox.bare("origin.git");
    let repo = sandbox.repo("work");
    repo.commit_file("a.txt", "a\n", "first");
    repo.run(&[
        "push",
        "--quiet",
        origin.path().to_str().unwrap(),
        "main",
        "main:old",
    ]);
    let id = protect(
        &origin,
        SnapshotRequest::refs("branchDelete", ["refs/heads/old"]),
        || {
            origin.run(&["branch", "--quiet", "-D", "old"]);
        },
    )
    .await;
    undo_id(&origin, &id, false).await;
    assert_eq!(origin.rev("old"), repo.rev("main"));
}

#[tokio::test]
async fn expiry() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.commit_file("a.txt", "a\n", "first");
    repo.run(&["tag", "-a", "v1", "-m", "Version 1"]);
    let git = repo.git().await;
    let mut ids = Vec::new();
    for number in 0..3 {
        repo.write("a.txt", format!("{number}\n"));
        let request = SnapshotRequest::worktree("reset").with_refs(["refs/tags/"]);
        ids.push(protect(&repo, request, || reset(&repo, "HEAD")).await);
    }
    let undo_refs = || repo.run(&["for-each-ref", "--format=%(refname)", "refs/jsi-git/"]);
    assert_eq!(undo_refs().lines().count(), 6, "{}", undo_refs());
    assert_eq!(undo::prune(&git).await.unwrap(), 0);

    // An old one, created by moving a recent one to an older id
    let old = format!("{:012x}-1", 1_700_000_000_000_u64);
    let recent = format!("refs/jsi-git/undo/{}", ids[0].as_str());
    repo.run(&["update-ref", &format!("refs/jsi-git/undo/{old}"), &recent]);
    repo.run(&["update-ref", &format!("refs/jsi-git/keep/{old}/0"), "v1"]);
    assert_eq!(undo::prune(&git).await.unwrap(), 1);
    assert_eq!(undo_refs().lines().count(), 6);

    // Too many of them
    let mut updates = String::new();
    for number in 0..undo::MAX_ENTRIES {
        let id = format!("{:012x}-1", 0x0fff_0000_0000_u64 + number as u64);
        updates += &format!("create refs/jsi-git/undo/{id} {}\n", repo.rev(&recent));
    }
    repo.run_with_stdin(&["update-ref", "--stdin"], updates.as_bytes());
    assert_eq!(undo::prune(&git).await.unwrap(), 3);
    assert!(!undo_refs().contains("keep"));
    let error = undo::undo(&git, &ids[0], false).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::RevisionNotFound);
}

#[tokio::test]
async fn hooks_and_identity_do_not_matter() {
    let sandbox = Sandbox::new();
    let repo = busy(&sandbox);
    sandbox.set_global_config("user.useConfigOnly", "true");
    repo.run(&["config", "--global", "--unset", "user.name"]);
    repo.run(&["config", "--global", "--unset", "user.email"]);
    repo.write(
        ".git/hooks/reference-transaction",
        "#!/bin/sh\nif grep -q jsi-git; then exit 1; fi\n",
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let hook = repo.path().join(".git/hooks/reference-transaction");
        fs::set_permissions(hook, fs::Permissions::from_mode(0o755)).unwrap();
    }
    round_trip(&repo, SnapshotRequest::worktree("reset"), || {
        reset(&repo, "HEAD~1");
    })
    .await;
}

#[tokio::test]
async fn a_locked_repository_is_left_alone() {
    let sandbox = Sandbox::new();
    let repo = busy(&sandbox);
    let id = protect(&repo, SnapshotRequest::worktree("reset"), || {
        reset(&repo, "HEAD")
    })
    .await;
    let before = observe(&repo);
    repo.write(".git/index.lock", "");
    let error = undo::undo(&repo.git().await, &id, false).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::LockHeld);
    assert_eq!(observe(&repo), before);
    assert!(
        repo.exists(".git/index.lock"),
        "the lock belongs to someone else"
    );
    repo.delete(".git/index.lock");
    undo_id(&repo, &id, false).await;
}

#[tokio::test]
async fn nothing_is_left_behind() {
    let sandbox = Sandbox::new();
    let repo = busy(&sandbox);
    let id = protect(&repo, SnapshotRequest::worktree("reset"), || {
        reset(&repo, "HEAD")
    })
    .await;
    undo_id(&repo, &id, false).await;
    let names = fs::read_dir(repo.path().join(".git")).unwrap().flatten();
    let left: Vec<_> = names
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.contains("jsi-git") || name.ends_with(".lock"))
        .collect();
    assert!(left.is_empty(), "{left:?}");
}

#[tokio::test]
async fn files_in_the_directory_of_an_absent_submodule_are_left_alone() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let oid = repo.commit_file("a", "1", "one");
    let gitlink = format!("160000,{oid},module");
    repo.run(&["update-index", "--add", "--cacheinfo", &gitlink]);
    repo.run(&["commit", "--quiet", "-m", "submodule"]);
    // Git does not show them, and does not touch them.
    repo.write("module/file", "the only copy");
    let request = SnapshotRequest::worktree("test");
    let id = protect(&repo, request, || {
        repo.run(&["rm", "--quiet", "--cached", "module"]);
    })
    .await;
    undo_id(&repo, &id, false).await;
    assert_eq!(repo.read("module/file"), b"the only copy");
}

#[tokio::test]
async fn branches_of_other_worktrees_go_back_if_their_files_stay() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "one");
    let old = repo.commit_file("a", "2", "two");
    repo.run(&["worktree", "add", "-q", "-b", "side", "../linked"]);
    let reworded = repo.run(&["commit-tree", "-p", "main~1", "-m", "new", "main^{tree}"]);
    for (new, is_possible) in [(reworded.trim(), true), ("main~1", false)] {
        let new = repo.rev(new);
        let request = || SnapshotRequest::worktree("test").with_refs(["refs/heads/side"]);
        let id = protect(&repo, request(), || {
            repo.run(&["update-ref", "refs/heads/side", &new]);
        })
        .await;
        let result = undo::undo(&repo.git().await, &id, false).await;
        if is_possible {
            assert!(matches!(result, Ok(UndoOutcome::Done { .. })), "{result:?}");
            assert_eq!(repo.rev("side"), old);
        } else {
            assert_eq!(result.unwrap_err().kind, GitErrorKind::BranchCheckedOut);
        }
    }
}

/// Git compares times in seconds, and some file systems give the number of a deleted file to the
/// next one: only the time of the index tells that a file can have changed since.
#[tokio::test]
async fn files_that_changed_within_a_second_are_restored() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("work");
    repo.run(&["config", "core.checkStat", "minimal"]);
    repo.run(&["config", "core.trustCtime", "false"]);
    // As if everything before the undo happened within the same second.
    let second = std::time::SystemTime::now() - std::time::Duration::from_secs(100);
    let set_time = |name: &str| {
        let file = fs::File::options().write(true).open(repo.path().join(name));
        file.unwrap().set_modified(second).unwrap();
    };
    // No `git status` after this: it would give the index a new date.
    let same_second = || {
        set_time("a.txt");
        set_time("b.txt");
        repo.run(&["update-index", "--refresh"]);
        set_time(".git/index");
    };
    repo.write("b.txt", "1");
    repo.commit_file("a.txt", "1", "one");
    repo.commit_file("a.txt", "2", "two");
    same_second();
    let id = protect(&repo, SnapshotRequest::worktree("reset"), || {
        repo.run(&["reset", "--quiet", "--hard", "HEAD~1"]);
        same_second();
    })
    .await;
    // This change must not be hidden either.
    repo.write("b.txt", "2");
    set_time("b.txt");
    set_time(".git/index");
    undo_id(&repo, &id, false).await;
    assert_eq!(repo.read("a.txt"), b"2");
    assert_eq!(repo.run(&["diff-files", "--name-only"]), "b.txt\n");
}
