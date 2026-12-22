#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind, RepoPath,
    branch::{
        CreateBranchOptions, DeleteBranchOutcome, LocalChanges, SwitchOutcome, SwitchTarget,
        compare, create_branch, delete_branch, description, rename_branch, set_description,
        set_upstream, switch,
    },
    stash,
    testkit::{Sandbox, TestRepo},
    validate::{BranchName, FullRefName, Revision},
};

fn name(value: &str) -> BranchName {
    BranchName::new(value).unwrap()
}

fn rev(value: &str) -> Revision {
    Revision::new(value).unwrap()
}

fn path(value: &str) -> RepoPath {
    RepoPath::try_from(value).unwrap()
}

fn to(value: &str) -> SwitchTarget {
    SwitchTarget::Branch { name: name(value) }
}

const DIRTY: &str = "é file.txt";

/// `main` and `other` differ on a file whose name has a space and an accent.
fn two_branches(sandbox: &Sandbox) -> TestRepo {
    let repo = sandbox.repo("repo");
    repo.write(DIRTY, "one\ntwo\nthree\nfour\nfive\n");
    repo.commit_file("kept", "kept\n", "base");
    repo.branch("other");
    repo.commit_file(DIRTY, "ONE\ntwo\nthree\nfour\nfive\n", "other");
    repo.switch("main");
    repo
}

fn current(repo: &TestRepo) -> String {
    repo.run(&["symbolic-ref", "--short", "HEAD"])
        .trim()
        .to_owned()
}

#[tokio::test]
async fn create_and_switch_with_odd_names() {
    let sandbox = Sandbox::new();
    let repo = two_branches(&sandbox);
    sandbox.set_global_config("checkout.guess", "true");
    let git = repo.git().await;

    let options = CreateBranchOptions {
        start: Some(rev("other")),
        ..CreateBranchOptions::default()
    };
    create_branch(&git, &name("feat/été"), &options)
        .await
        .unwrap();
    assert_eq!(current(&repo), "main");
    assert_eq!(repo.rev("feat/été"), repo.rev("other"));
    let again = create_branch(&git, &name("feat/été"), &options).await;
    assert_eq!(again.unwrap_err().kind, GitErrorKind::AlreadyExists);

    switch(&git, &to("feat/été"), LocalChanges::Keep)
        .await
        .unwrap();
    assert_eq!(current(&repo), "feat/été");

    let new = SwitchTarget::NewBranch {
        name: name("new"),
        start: Some(rev("main")),
        track: Some(true),
        force: false,
    };
    switch(&git, &new, LocalChanges::Keep).await.unwrap();
    assert_eq!(current(&repo), "new");
    assert_eq!(
        repo.run(&["config", "branch.new.merge"]),
        "refs/heads/main\n"
    );

    let detached = SwitchTarget::Detached {
        revision: rev("other"),
    };
    switch(&git, &detached, LocalChanges::Keep).await.unwrap();
    assert!(repo.try_run(&["symbolic-ref", "-q", "HEAD"]).code != 0);
    assert_eq!(repo.rev("HEAD"), repo.rev("other"));

    // No guessing: a branch that does not exist is an error.
    let missing = switch(&git, &to("nope"), LocalChanges::Keep).await;
    assert_eq!(missing.unwrap_err().kind, GitErrorKind::RevisionNotFound);
}

#[tokio::test]
async fn blocked_switch_reports_the_files() {
    let sandbox = Sandbox::new();
    let repo = two_branches(&sandbox);
    repo.switch("other");
    repo.commit_file("new file", "theirs\n", "add");
    repo.switch("main");
    repo.write(DIRTY, "local\n");
    repo.write("kept", "local too\n");
    repo.write("new file", "mine\n");

    let outcome = switch(&repo.git().await, &to("other"), LocalChanges::Keep)
        .await
        .unwrap();
    assert_eq!(
        outcome,
        SwitchOutcome::Blocked {
            files: vec![path(DIRTY)],
            untracked: vec![path("new file")],
        }
    );
    assert_eq!(current(&repo), "main");
    assert_eq!(repo.read(DIRTY), b"local\n");
}

#[cfg(unix)]
#[tokio::test]
async fn blocked_switch_with_a_line_break_in_a_name() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a\nb", "1\n", "base");
    repo.branch("other");
    repo.commit_file("a\nb", "2\n", "other");
    repo.switch("main");
    repo.write("a\nb", "3\n");
    let outcome = switch(&repo.git().await, &to("other"), LocalChanges::Keep)
        .await
        .unwrap();
    assert_eq!(
        outcome,
        SwitchOutcome::Blocked {
            files: vec![path("a\nb")],
            untracked: vec![],
        }
    );
}

#[tokio::test]
async fn switch_taking_the_changes_along() {
    let sandbox = Sandbox::new();
    let repo = two_branches(&sandbox);
    let git = repo.git().await;
    // Another part of the file: stashing and reapplying merges it.
    let local = "one\ntwo\nthree\nfour\nFIVE\n";
    let merged = "ONE\ntwo\nthree\nfour\nFIVE\n";

    repo.write(DIRTY, local);
    repo.write("untracked", "u\n");
    let outcome = switch(&git, &to("other"), LocalChanges::StashAndReapply)
        .await
        .unwrap();
    assert_eq!(
        outcome,
        SwitchOutcome::Switched {
            stash: None,
            conflicts: vec![],
            not_restored: vec![],
        }
    );
    assert_eq!(repo.read(DIRTY), merged.as_bytes());
    assert!(repo.exists("untracked"));
    assert_eq!(stash::list(&git).await.unwrap(), []);

    let outcome = switch(&git, &to("main"), LocalChanges::Stash)
        .await
        .unwrap();
    let SwitchOutcome::Switched {
        stash: Some(kept), ..
    } = outcome
    else {
        panic!("{outcome:?}");
    };
    assert!(!repo.exists("untracked"));
    let stashes = stash::list(&git).await.unwrap();
    assert_eq!(stashes[0].to_ref(), kept);
    assert_eq!(stashes[0].message, "On other: Before switching to main");
}

#[tokio::test]
async fn switch_with_conflicts() {
    let sandbox = Sandbox::new();
    let repo = two_branches(&sandbox);
    let git = repo.git().await;

    repo.write(DIRTY, "local\n");
    let outcome = switch(&git, &to("other"), LocalChanges::StashAndReapply)
        .await
        .unwrap();
    let SwitchOutcome::Switched {
        stash, conflicts, ..
    } = outcome
    else {
        panic!("{outcome:?}");
    };
    assert_eq!(conflicts, [path(DIRTY)]);
    assert!(stash.is_some());
    assert_eq!(current(&repo), "other");

    repo.run(&["reset", "--hard", "--quiet"]);
    repo.switch("main");
    repo.write(DIRTY, "local\n");
    let stashes = |repo: &TestRepo| repo.run(&["stash", "list"]).lines().count();
    let before = stashes(&repo);
    let outcome = switch(&git, &to("other"), LocalChanges::Merge)
        .await
        .unwrap();
    let SwitchOutcome::Switched {
        conflicts, stash, ..
    } = outcome
    else {
        panic!("{outcome:?}");
    };
    assert_eq!(conflicts, [path(DIRTY)]);
    // Recent versions also keep them there.
    let top = repo.try_run(&["rev-parse", "--verify", "--quiet", "stash@{0}"]);
    let has_new = stashes(&repo) > before;
    assert_eq!(
        stash.map(|stash| stash.oid),
        has_new.then(|| top.stdout.trim().to_owned())
    );

    repo.run(&["reset", "--hard", "--quiet"]);
    repo.switch("main");
    repo.write(DIRTY, "local\n");
    switch(&git, &to("other"), LocalChanges::Discard)
        .await
        .unwrap();
    assert_eq!(repo.read(DIRTY), b"ONE\ntwo\nthree\nfour\nfive\n");
}

#[tokio::test]
async fn failed_switch_gives_the_changes_back() {
    let sandbox = Sandbox::new();
    let repo = two_branches(&sandbox);
    repo.run(&["worktree", "add", "--quiet", "../linked", "other"]);
    repo.write("kept", "staged\n");
    repo.stage_all();
    repo.write("untracked", "u\n");
    let git = repo.git().await;

    let error = switch(&git, &to("other"), LocalChanges::Stash)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::BranchCheckedOut);
    assert_eq!(repo.staged("kept"), "staged\n");
    assert!(repo.exists("untracked"));
    assert_eq!(stash::list(&git).await.unwrap(), []);
}

#[tokio::test]
async fn orphan_branches_and_empty_repositories() {
    let sandbox = Sandbox::new();
    let repo = two_branches(&sandbox);
    let git = repo.git().await;

    let kept = SwitchTarget::Orphan {
        name: name("with-files"),
        keep_files: true,
        start: Some(rev("other")),
    };
    switch(&git, &kept, LocalChanges::Keep).await.unwrap();
    assert_eq!(current(&repo), "with-files");
    assert_eq!(repo.staged(DIRTY), "ONE\ntwo\nthree\nfour\nfive\n");
    repo.commit("root");

    let empty = SwitchTarget::Orphan {
        name: name("empty"),
        keep_files: false,
        start: None,
    };
    switch(&git, &empty, LocalChanges::Keep).await.unwrap();
    assert!(!repo.exists("kept"));

    // Still without commits.
    let new = SwitchTarget::NewBranch {
        name: name("first"),
        start: None,
        track: None,
        force: false,
    };
    switch(&git, &new, LocalChanges::Stash).await.unwrap();
    assert_eq!(current(&repo), "first");
    rename_branch(&git, &name("first"), &name("second"), false)
        .await
        .unwrap();
    assert_eq!(current(&repo), "second");
    let missing = create_branch(&git, &name("x"), &CreateBranchOptions::default()).await;
    assert_eq!(missing.unwrap_err().kind, GitErrorKind::RevisionNotFound);
}

#[tokio::test]
async fn delete_reports_what_is_not_merged() {
    let sandbox = Sandbox::new();
    let repo = two_branches(&sandbox);
    let git = repo.git().await;
    let tip = repo.rev("other");

    let outcome = delete_branch(&git, &name("other"), false).await.unwrap();
    let DeleteBranchOutcome::NotMerged {
        oid,
        commits,
        total,
        only_here,
    } = outcome
    else {
        panic!("{outcome:?}");
    };
    assert_eq!((oid.as_str(), total, only_here), (tip.as_str(), 1, 1));
    assert_eq!(commits[0].subject, "other");

    // Kept by a tag: not merged still, but not lost. Restore points do not count.
    repo.run(&["update-ref", "refs/jsi-git/undo/1", "other"]);
    let outcome = delete_branch(&git, &name("other"), false).await.unwrap();
    assert!(matches!(
        outcome,
        DeleteBranchOutcome::NotMerged { only_here: 1, .. }
    ));
    repo.run(&["tag", "keep", "other"]);
    let outcome = delete_branch(&git, &name("other"), false).await.unwrap();
    assert!(matches!(
        outcome,
        DeleteBranchOutcome::NotMerged { only_here: 0, .. }
    ));

    let outcome = delete_branch(&git, &name("other"), true).await.unwrap();
    assert_eq!(outcome, DeleteBranchOutcome::Deleted { oid: tip });
    let gone = delete_branch(&git, &name("other"), false).await;
    assert_eq!(gone.unwrap_err().kind, GitErrorKind::RevisionNotFound);
    let checked_out = delete_branch(&git, &name("main"), true).await;
    assert_eq!(
        checked_out.unwrap_err().kind,
        GitErrorKind::BranchCheckedOut
    );
}

#[tokio::test]
async fn upstream_description_and_rename() {
    let sandbox = Sandbox::new();
    let repo = two_branches(&sandbox);
    let git = repo.git().await;
    let branch = name("other");
    let main = FullRefName::new("refs/heads/main").unwrap();

    set_upstream(&git, &branch, Some(&main)).await.unwrap();
    assert_eq!(
        repo.run(&["rev-parse", "--abbrev-ref", "other@{u}"]),
        "main\n"
    );
    set_upstream(&git, &branch, None).await.unwrap();
    assert!(repo.try_run(&["rev-parse", "other@{u}"]).code != 0);

    assert_eq!(description(&git, &branch).await.unwrap(), None);
    let text = "-first \"line\"\n# second é";
    set_description(&git, &branch, Some(text)).await.unwrap();
    assert_eq!(description(&git, &branch).await.unwrap().unwrap(), text);

    let renamed = name("a.b/c-d");
    let clash = rename_branch(&git, &branch, &name("main"), false).await;
    assert_eq!(clash.unwrap_err().kind, GitErrorKind::AlreadyExists);
    rename_branch(&git, &branch, &renamed, false).await.unwrap();
    assert_eq!(description(&git, &renamed).await.unwrap().unwrap(), text);
    set_description(&git, &renamed, None).await.unwrap();
    set_description(&git, &renamed, None).await.unwrap();
    assert_eq!(description(&git, &renamed).await.unwrap(), None);
}

#[tokio::test]
async fn comparison() {
    let sandbox = Sandbox::new();
    sandbox.set_global_config("log.showSignature", "true");
    sandbox.set_global_config("log.date", "relative");
    sandbox.set_global_config("log.decorate", "full");
    let repo = two_branches(&sandbox);
    let base = repo.rev("main");
    repo.commit_file("kept", "more\n", "ours");
    let git = repo.git().await;

    let found = compare(&git, &rev("main"), &rev("other")).await.unwrap();
    assert_eq!(found.merge_bases, [base]);
    assert_eq!((found.left_total, found.right_total), (1, 1));
    assert_eq!(found.only_left[0].subject, "ours");
    assert_eq!(found.only_right[0].oid, repo.rev("other"));

    repo.run(&["switch", "--quiet", "--orphan", "alone"]);
    repo.commit("alone");
    let unrelated = compare(&git, &rev("alone"), &rev("main")).await.unwrap();
    assert!(unrelated.merge_bases.is_empty());
}
