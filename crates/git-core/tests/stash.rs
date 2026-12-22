#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind, RepoPath,
    diff::DiffOptions,
    runner::Feature,
    stash::{
        StashApplyOutcome, StashPushOptions, StashRef, apply, branch, clear, drop_stash, export,
        import, list, pop, push, rename, show,
    },
    testkit::{Sandbox, TestRepo},
    validate::{BranchName, FullRefName, Revision},
};

const FILE: &str = "é file";

fn path(value: &str) -> RepoPath {
    RepoPath::try_from(value).unwrap()
}

fn repo(sandbox: &Sandbox) -> TestRepo {
    let repo = sandbox.repo("repo");
    repo.commit_file(FILE, "base\n", "base");
    repo
}

fn untracked() -> StashPushOptions {
    StashPushOptions {
        include_untracked: true,
        ..StashPushOptions::default()
    }
}

/// Stashes a change of the tracked file, with a message.
async fn stash(repo: &TestRepo, content: &str) -> StashRef {
    repo.write(FILE, content);
    let options = StashPushOptions {
        message: Some(content.trim().to_owned()),
        ..StashPushOptions::default()
    };
    push(&repo.git().await, &options).await.unwrap().unwrap()
}

#[tokio::test]
async fn push_list_and_show() {
    let sandbox = Sandbox::new();
    for (key, value) in [
        ("log.date", "relative"),
        ("stash.showIncludeUntracked", "false"),
        ("log.showSignature", "true"),
        ("status.showUntrackedFiles", "no"),
    ] {
        sandbox.set_global_config(key, value);
    }
    let repo = repo(&sandbox);
    let git = repo.git().await;
    assert_eq!(list(&git).await.unwrap(), []);
    assert_eq!(push(&git, &untracked()).await.unwrap(), None);

    repo.write(FILE, "staged\n");
    repo.stage_all();
    repo.write(FILE, "unstaged\n");
    repo.write("new dir/né", "new\n");
    let options = StashPushOptions {
        message: Some("-my \"work\" é".to_owned()),
        ..untracked()
    };
    let made = push(&git, &options).await.unwrap().unwrap();
    assert_eq!(repo.read(FILE), b"base\n");
    assert!(!repo.exists("new dir"));

    let entries = list(&git).await.unwrap();
    assert_eq!(entries[0].to_ref(), made);
    assert_eq!(entries[0].message, "On main: -my \"work\" é");
    assert_eq!(entries[0].branch.as_deref(), Some("main"));
    assert_eq!(entries[0].base, repo.rev("HEAD"));
    assert!(entries[0].has_untracked && entries[0].time > 0);

    let detail = show(&git, &made, &DiffOptions::default()).await.unwrap();
    assert_eq!(detail.files[0].path, path(FILE));
    assert_eq!(detail.staged[0].path, path(FILE));
    assert_eq!(detail.untracked[0].path, path("new dir/né"));
    assert!(detail.untracked_commit.is_some());

    assert_eq!(
        apply(&git, &made, true).await.unwrap(),
        StashApplyOutcome::Applied
    );
    assert_eq!(repo.staged(FILE), "staged\n");
    assert_eq!(repo.read(FILE), b"unstaged\n");
    assert!(repo.exists("new dir/né"));
    assert_eq!(list(&git).await.unwrap().len(), 1);
}

#[tokio::test]
async fn partial_stashes() {
    let sandbox = Sandbox::new();
    let repo = repo(&sandbox);
    repo.commit_file("other", "base\n", "other");
    let git = repo.git().await;

    repo.write(FILE, "changed\n");
    repo.write("other", "changed\n");
    let nothing = StashPushOptions {
        paths: Some(vec![]),
        ..StashPushOptions::default()
    };
    assert_eq!(push(&git, &nothing).await.unwrap(), None);
    let one = StashPushOptions {
        paths: Some(vec![path(FILE)]),
        ..StashPushOptions::default()
    };
    push(&git, &one).await.unwrap().unwrap();
    assert_eq!(repo.read(FILE), b"base\n");
    assert_eq!(repo.read("other"), b"changed\n");

    repo.write(FILE, "staged\n");
    repo.run(&["add", FILE]);
    let staged = StashPushOptions {
        staged_only: true,
        ..StashPushOptions::default()
    };
    push(&git, &staged).await.unwrap().unwrap();
    assert_eq!(repo.read(FILE), b"base\n");
    assert_eq!(repo.read("other"), b"changed\n");

    repo.run(&["add", "other"]);
    let keep = StashPushOptions {
        keep_index: true,
        ..StashPushOptions::default()
    };
    push(&git, &keep).await.unwrap().unwrap();
    assert_eq!(repo.staged("other"), "changed\n");
}

#[tokio::test]
async fn never_touches_another_stash() {
    let sandbox = Sandbox::new();
    let repo = repo(&sandbox);
    let git = repo.git().await;
    let first = stash(&repo, "first\n").await;
    // The list changed: `first` is now at position 1.
    let second = stash(&repo, "second\n").await;
    drop_stash(&git, &first).await.unwrap();
    let left = list(&git).await.unwrap();
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].oid, second.oid);

    let gone = drop_stash(&git, &first).await;
    assert_eq!(gone.unwrap_err().kind, GitErrorKind::RevisionNotFound);
    assert_eq!(list(&git).await.unwrap().len(), 1);

    assert_eq!(clear(&git).await.unwrap()[0].oid, second.oid);
    assert_eq!(list(&git).await.unwrap(), []);
}

#[tokio::test]
async fn conflicts_and_files_in_the_way() {
    let sandbox = Sandbox::new();
    let repo = repo(&sandbox);
    let git = repo.git().await;
    repo.write("untracked", "stashed\n");
    repo.write(FILE, "stashed\n");
    let made = push(&git, &untracked()).await.unwrap().unwrap();

    repo.write(FILE, "local\n");
    let outcome = pop(&git, &made, false).await.unwrap();
    assert_eq!(
        outcome,
        StashApplyOutcome::Blocked {
            files: vec![path(FILE)],
        }
    );
    assert_eq!(repo.read(FILE), b"local\n");
    assert!(!repo.exists("untracked"));

    repo.run(&["checkout", "--quiet", "--", "."]);
    repo.write("untracked", "local\n");
    let outcome = pop(&git, &made, false).await.unwrap();
    assert_eq!(
        outcome,
        StashApplyOutcome::Blocked {
            files: vec![path("untracked")],
        }
    );
    assert_eq!(repo.read("untracked"), b"local\n");
    assert_eq!(repo.read(FILE), b"base\n");

    repo.delete("untracked");
    repo.run(&["checkout", "--quiet", "--", "."]);
    repo.commit_file(FILE, "committed\n", "other change");
    let outcome = pop(&git, &made, false).await.unwrap();
    assert_eq!(
        outcome,
        StashApplyOutcome::Conflicts {
            files: vec![path(FILE)],
        }
    );
    assert_eq!(list(&git).await.unwrap().len(), 1);
    repo.delete("untracked");
    let again = apply(&git, &made, false).await;
    assert_eq!(again.unwrap_err().kind, GitErrorKind::UnmergedFiles);

    repo.run(&["reset", "--quiet", "--hard", "HEAD~1"]);
    assert_eq!(
        pop(&git, &made, false).await.unwrap(),
        StashApplyOutcome::Applied
    );
    assert_eq!(list(&git).await.unwrap(), []);
}

#[tokio::test]
async fn branch_from_a_stash() {
    let sandbox = Sandbox::new();
    let repo = repo(&sandbox);
    let git = repo.git().await;
    let older = stash(&repo, "older\n").await;
    stash(&repo, "newer\n").await;
    repo.commit_file(FILE, "moved on\n", "moved on");

    let name = BranchName::new("from/stash é").unwrap_err();
    assert_eq!(name.kind, GitErrorKind::InvalidInput);
    let name = BranchName::new("from/stash-é").unwrap();
    assert_eq!(
        branch(&git, &name, &older).await.unwrap(),
        StashApplyOutcome::Applied
    );
    assert_eq!(repo.read(FILE), b"older\n");
    let left = list(&git).await.unwrap();
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].message, "On main: newer");
}

#[tokio::test]
async fn rename_keeps_the_content() {
    let sandbox = Sandbox::new();
    let repo = repo(&sandbox);
    let git = repo.git().await;
    let first = stash(&repo, "first\n").await;
    let second = stash(&repo, "second\n").await;

    let renamed = rename(&git, &first, "better é").await.unwrap();
    let entries = list(&git).await.unwrap();
    let messages: Vec<_> = entries.iter().map(|e| e.message.as_str()).collect();
    assert_eq!(messages, ["On main: better é", "On main: second"]);
    assert_eq!(entries[1].oid, second.oid);
    assert_eq!(
        repo.rev(&format!("{}^{{tree}}", renamed.oid)),
        repo.rev(&format!("{}^{{tree}}", first.oid))
    );

    // The most recent one too.
    let again = rename(&git, &renamed, "best").await.unwrap();
    let entries = list(&git).await.unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].message, "On main: best");
    assert_eq!(entries[0].oid, again.oid);
    let same = rename(&git, &again, "best").await.unwrap();
    assert_eq!(list(&git).await.unwrap().len(), 2, "{same:?}");
}

#[tokio::test]
async fn export_and_import() {
    let sandbox = Sandbox::new();
    let repo = repo(&sandbox);
    let git = repo.git().await;
    if !git.supports(Feature::StashExport) {
        let refused = import(&git, &Revision::head()).await;
        assert_eq!(refused.unwrap_err().kind, GitErrorKind::Unsupported);
        return;
    }
    stash(&repo, "first\n").await;
    let second = stash(&repo, "second\n").await;
    let to = FullRefName::new("refs/exported/stashes").unwrap();
    export(&git, &[], &to).await.unwrap();
    clear(&git).await.unwrap();
    import(&git, &Revision::new(to.as_str()).unwrap())
        .await
        .unwrap();
    let entries = list(&git).await.unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].message, "On main: second");

    let one = FullRefName::new("refs/exported/one").unwrap();
    export(&git, &[entries[1].to_ref()], &one).await.unwrap();
    let gone = export(&git, &[second], &one).await;
    assert!(gone.is_ok() || gone.unwrap_err().kind == GitErrorKind::RevisionNotFound);
}
