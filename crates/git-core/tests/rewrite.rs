#![allow(clippy::unwrap_used)]

use std::{
    collections::HashMap,
    fs,
    sync::{Arc, Mutex},
};

use git_core::{
    GitErrorKind, RepoPath,
    diff::{self, DiffContent, DiffOptions, DiffTarget, LineKind},
    rewrite::{
        CommitChange, CommitDate, CommitMetadata, CommitPart, DirectoryChange, EmptiedCommits,
        HistoryFilter, Identity, IdentityChange, PathGlob, PathPattern, PlanResult, Rewrite,
        RewriteOptions, RewriteOutcome, RewritePlan, RewriteRefusal, RewriteResult, RewriteScope,
        RewrittenRefKind, Secret, TextReplacement, execute, plan, purge, purge_impact,
    },
    stage::{HunkSelection, PartialChange},
    testkit::{Sandbox, TestRepo},
    validate::{FullRefName, Revision},
};

fn path(path: &str) -> RepoPath {
    RepoPath::try_from(path).unwrap()
}

fn rev(revision: &str) -> Revision {
    Revision::new(revision).unwrap()
}

fn reword(commit: &str, message: &str) -> Rewrite {
    Rewrite::EditCommit {
        commit: rev(commit),
        changes: CommitMetadata {
            message: Some(message.to_owned()),
            ..CommitMetadata::default()
        },
    }
}

fn drop_commit(commit: &str) -> Rewrite {
    Rewrite::DropCommit {
        commit: rev(commit),
    }
}

fn whole(name: &str) -> CommitChange {
    CommitChange::File { path: path(name) }
}

fn part(message: &str, changes: Vec<CommitChange>) -> CommitPart {
    CommitPart {
        message: message.to_owned(),
        changes,
    }
}

fn remove(names: &[&str]) -> HistoryFilter {
    HistoryFilter {
        remove_paths: names
            .iter()
            .map(|name| PathPattern::Path { path: path(name) })
            .collect(),
        ..HistoryFilter::default()
    }
}

fn replace(find: &str) -> HistoryFilter {
    HistoryFilter {
        replace_text: vec![TextReplacement {
            find: Secret::new(find),
            replace: None,
        }],
        ..HistoryFilter::default()
    }
}

/// Everything that a user or git can see: refs, reflogs, index, files, and even unused objects.
fn state(repo: &TestRepo) -> Vec<String> {
    let mut state = vec![
        repo.run(&["for-each-ref"]),
        repo.try_run(&["symbolic-ref", "HEAD"]).stdout,
        repo.try_run(&["reflog", "show", "--all"]).stdout,
        repo.run(&["cat-file", "--batch-all-objects", "--batch-check"]),
    ];
    if repo.exists(".git") {
        // First, because it can save new dates in the index.
        state.push(repo.run(&["status", "--porcelain"]));
        state.push(repo.run(&["ls-files", "--stage", "--debug"]));
        state.push(repo.run(&["diff"]));
    }
    state
}

async fn planned(repo: &TestRepo, rewrite: &Rewrite, options: &RewriteOptions) -> RewritePlan {
    let before = state(repo);
    let result = plan(&repo.git().await, rewrite, options).await.unwrap();
    assert_eq!(state(repo), before, "planning left traces");
    match result {
        PlanResult::Ready { plan } => *plan,
        PlanResult::Refused { reason } => panic!("refused: {reason:?}"),
    }
}

async fn refused(repo: &TestRepo, rewrite: &Rewrite, options: &RewriteOptions) -> RewriteRefusal {
    let before = state(repo);
    let result = plan(&repo.git().await, rewrite, options).await.unwrap();
    assert_eq!(state(repo), before, "a refusal left traces");
    match result {
        PlanResult::Refused { reason } => reason,
        PlanResult::Ready { plan } => panic!("not refused: {plan:?}"),
    }
}

async fn apply_plan(
    repo: &TestRepo,
    rewrite: &Rewrite,
    options: &RewriteOptions,
    plan: &RewritePlan,
) -> RewriteOutcome {
    // The time passes between both.
    repo.sandbox().tick();
    let result = execute(&repo.git().await, rewrite, options, plan)
        .await
        .unwrap();
    let RewriteResult::Done { outcome } = result else {
        panic!("not done: {result:?}");
    };
    assert_eq!(outcome.refs, plan.refs);
    assert_eq!(outcome.commits.len(), plan.commits as usize);
    for reference in &outcome.refs {
        match &reference.new {
            Some(new) => assert_eq!(repo.rev(&reference.name), *new),
            None => assert_ne!(
                repo.try_run(&["rev-parse", "-q", "--verify", &reference.name])
                    .code,
                0
            ),
        }
    }
    let fsck = repo.try_run(&["fsck", "--full", "--strict", "--no-dangling"]);
    assert_eq!(fsck.code, 0, "{fsck:?}");
    outcome
}

async fn rewrite_with(
    repo: &TestRepo,
    rewrite: &Rewrite,
    options: &RewriteOptions,
) -> RewriteOutcome {
    let plan = planned(repo, rewrite, options).await;
    apply_plan(repo, rewrite, options, &plan).await
}

async fn rewritten(repo: &TestRepo, rewrite: &Rewrite) -> RewriteOutcome {
    rewrite_with(repo, rewrite, &RewriteOptions::default()).await
}

async fn filtered(repo: &TestRepo, filter: HistoryFilter) -> RewriteOutcome {
    rewritten(repo, &Rewrite::FilterHistory { filter }).await
}

fn map(outcome: &RewriteOutcome) -> HashMap<String, Vec<String>> {
    outcome
        .commits
        .iter()
        .map(|commit| (commit.old.clone(), commit.new.clone()))
        .collect()
}

fn subjects(repo: &TestRepo, revision: &str) -> Vec<String> {
    repo.run(&["log", "--topo-order", "--format=%s", revision])
        .lines()
        .map(str::to_owned)
        .collect()
}

fn tree(repo: &TestRepo, revision: &str) -> String {
    repo.rev(&format!("{revision}^{{tree}}"))
}

fn show(repo: &TestRepo, object: &str) -> String {
    repo.run(&["cat-file", "blob", object])
}

fn files(repo: &TestRepo, revision: &str) -> Vec<String> {
    repo.run(&["ls-tree", "-r", "-z", "--name-only", revision])
        .split_terminator('\0')
        .map(str::to_owned)
        .collect()
}

fn status(repo: &TestRepo) -> String {
    repo.run(&["status", "--porcelain"])
}

fn raw(repo: &TestRepo, revision: &str) -> String {
    repo.run(&["cat-file", "-p", revision])
}

/// Selects the changed lines of a commit whose text is given with its mark: `-old`, `+new`.
async fn lines(repo: &TestRepo, commit: &str, name: &str, texts: &[&str]) -> CommitChange {
    let options = DiffOptions::default();
    let target = DiffTarget::Commit {
        revision: rev(commit),
        parent: None,
    };
    let file = diff::file(&repo.git().await, &target, &path(name), None, &options)
        .await
        .unwrap()
        .unwrap();
    let DiffContent::Text { hunks } = &file.content else {
        panic!("not text");
    };
    let hunks = hunks.iter().enumerate().map(|(index, hunk)| {
        let selected = hunk.lines.iter().enumerate().filter(|(_, line)| {
            let mark = match line.kind {
                LineKind::Added => '+',
                LineKind::Deleted => '-',
                LineKind::Context => ' ',
            };
            texts.contains(&format!("{mark}{}", line.text).as_str())
        });
        HunkSelection {
            hunk: index as u32,
            lines: Some(selected.map(|(index, _)| index as u32).collect()),
        }
    });
    CommitChange::Lines {
        change: PartialChange {
            path: path(name),
            original_path: file.original_path.clone(),
            options,
            fingerprint: file.fingerprint.clone(),
            hunks: hunks.collect(),
        },
    }
}

/// Configuration that changes what commands print or do.
fn make_hostile(sandbox: &Sandbox) {
    for (key, value) in [
        ("diff.renames", "copies"),
        ("diff.noprefix", "true"),
        ("diff.external", "false"),
        ("diff.ignoreSubmodules", "all"),
        ("diff.orderFile", "/nonexistent"),
        ("diff.algorithm", "patience"),
        ("merge.renames", "false"),
        ("merge.directoryRenames", "true"),
        ("merge.conflictStyle", "zdiff3"),
        ("merge.ff", "only"),
        ("commit.gpgSign", "true"),
        ("tag.gpgSign", "true"),
        ("gpg.program", "false"),
        ("log.showSignature", "true"),
        ("log.date", "relative"),
        ("log.decorate", "full"),
        ("i18n.logOutputEncoding", "ISO-8859-1"),
        ("color.ui", "always"),
        ("core.quotePath", "true"),
        ("core.abbrev", "5"),
        ("core.logAllRefUpdates", "always"),
        ("core.commentChar", "x"),
        ("apply.whitespace", "error"),
        ("apply.ignoreWhitespace", "change"),
        ("submodule.recurse", "true"),
        ("transfer.unpackLimit", "1"),
        ("status.showUntrackedFiles", "all"),
        ("rebase.updateRefs", "true"),
        ("gc.pruneExpire", "never"),
        ("gc.reflogExpire", "now"),
        ("core.compression", "0"),
    ] {
        sandbox.set_global_config(key, value);
    }
}

#[tokio::test]
async fn rewording_keeps_all_files_and_the_rest_of_the_history() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let root = repo.commit_file("a", "1", "root");
    let target = repo.commit_file("b", "1", "bad message");
    repo.branch("topic");
    repo.commit_file("t", "1", "on topic");
    repo.switch("main");
    repo.commit_file("c", "1", "on main");
    let merge = repo.merge(&["topic"]);
    repo.commit("empty");
    let trees = repo.run(&["log", "--topo-order", "--format=%T %an %ae %ad"]);

    let rewrite = reword(&target, "\n\nGood message é  \n\n\nbody\n\n");
    let plan = planned(&repo, &rewrite, &RewriteOptions::default()).await;
    assert_eq!((plan.commits, plan.dropped), (5, 0));
    assert!(plan.refs.iter().all(|reference| !reference.content_changed));
    let names: Vec<_> = plan
        .refs
        .iter()
        .map(|reference| &reference.name[..])
        .collect();
    assert_eq!(names, ["refs/heads/main", "refs/heads/topic"]);
    assert!(plan.emptied.is_empty());

    let outcome = apply_plan(&repo, &rewrite, &RewriteOptions::default(), &plan).await;
    assert_eq!(
        repo.run(&["log", "--topo-order", "--format=%T %an %ae %ad"]),
        trees
    );
    assert_eq!(status(&repo), "");
    let map = map(&outcome);
    assert_eq!(
        repo.run(&["log", "-1", "--format=%B", &map[&target][0]]),
        "Good message é\n\nbody\n\n"
    );
    assert_eq!(repo.rev(&format!("{}^", map[&target][0])), root);
    assert!(!map.contains_key(&root));
    // The parents of the merge keep their order.
    assert_eq!(repo.rev("main~1"), map[&merge][0]);
    assert_eq!(repo.rev("main~1^2"), repo.rev("topic"));
    assert!(
        repo.run(&["reflog", "-1", "main"])
            .contains("rewrite: edit commit")
    );
}

#[tokio::test]
async fn metadata_of_the_root_commit() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let root = repo.commit_file("a", "1", "root");
    let child = repo.commit_file("a", "2", "child");
    let rewrite = Rewrite::EditCommit {
        commit: rev(&root),
        changes: CommitMetadata {
            message: None,
            author: Some(Identity {
                name: "Zoé".to_owned(),
                email: "zoe@example.com".to_owned(),
            }),
            author_date: Some(CommitDate {
                time: 1_000_000_000,
                utc_offset: -210,
            }),
            committer_date: Some(CommitDate {
                time: 1_000_000_001,
                utc_offset: 60,
            }),
        },
    };
    let committed = repo.run(&["log", "-1", "--format=%cd", &child]);
    let options = RewriteOptions {
        keep_committer: true,
        ..RewriteOptions::default()
    };
    rewrite_with(&repo, &rewrite, &options).await;
    let commit = raw(&repo, "main~1");
    assert!(commit.contains("author Zoé <zoe@example.com> 1000000000 -0330\n"));
    assert!(commit.contains("> 1000000001 +0100\n"));
    assert!(commit.ends_with("\nroot\n"));
    assert_eq!(repo.run(&["log", "-1", "--format=%cd"]), committed);

    let bad = |name: &str| Rewrite::EditCommit {
        commit: rev("main"),
        changes: CommitMetadata {
            author: Some(Identity {
                name: name.to_owned(),
                email: "x".to_owned(),
            }),
            ..CommitMetadata::default()
        },
    };
    for name in ["a <b>", "a\nb", " "] {
        let error = plan(&repo.git().await, &bad(name), &options)
            .await
            .unwrap_err();
        assert_eq!(error.kind, GitErrorKind::InvalidInput);
    }
    let error = plan(&repo.git().await, &reword("main", " \n"), &options)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::InvalidInput);
}

#[tokio::test]
async fn nothing_to_do() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let options = RewriteOptions::default();
    // Without any commit.
    let error = plan(&repo.git().await, &reword("HEAD", "x"), &options)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::RevisionNotFound);
    let filter = Rewrite::FilterHistory {
        filter: remove(&["x"]),
    };
    assert_eq!(
        refused(&repo, &filter, &options).await,
        RewriteRefusal::NothingChanges
    );

    repo.commit_file("a", "1", "one");
    assert_eq!(
        refused(&repo, &reword("HEAD", "one\n\n"), &options).await,
        RewriteRefusal::NothingChanges
    );
    assert_eq!(
        refused(&repo, &filter, &options).await,
        RewriteRefusal::NothingChanges
    );
    let empty = Rewrite::FilterHistory {
        filter: HistoryFilter::default(),
    };
    let error = plan(&repo.git().await, &empty, &options).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::InvalidInput);
}

#[tokio::test]
async fn commits_in_a_legacy_encoding() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", b"caf\xe9\n", "root");
    let tree = tree(&repo, "HEAD");
    let commit = [
        format!("tree {tree}\nauthor Ren").into_bytes(),
        b"\xe9 <r@x> 1 +0000\ncommitter Ren\xe9 <r@x> 1 +0000\nencoding ISO-8859-1\nx-odd 1\n 2\n\n\xe9t\xe9\n".to_vec(),
    ]
    .concat();
    let first = repo.run_with_stdin(&["hash-object", "-w", "-t", "commit", "--stdin"], &commit);
    let first = first.trim();
    let second = [
        format!("tree {tree}\nparent {first}\nauthor Ren").into_bytes(),
        b"\xe9 <r@x> 2 +0000\ncommitter Ren\xe9 <r@x> 2 +0000\nencoding ISO-8859-1\nx-odd 1\n 2\n\nd\xe9j\xe0\n".to_vec(),
    ]
    .concat();
    let second = repo.run_with_stdin(&["hash-object", "-w", "-t", "commit", "--stdin"], &second);
    repo.run(&["reset", "--hard", second.trim()]);

    rewritten(&repo, &reword(first, "nouveau ☃")).await;
    let edited = raw(&repo, "HEAD~1");
    assert!(edited.contains("author René <r@x> 1 +0000\n"), "{edited}");
    assert!(!edited.contains("encoding"));
    assert!(edited.contains("x-odd 1\n 2\n\nnouveau ☃\n"), "{edited}");
    // The descendant keeps its own bytes.
    assert!(
        raw(&repo, "HEAD").contains("encoding ISO-8859-1\nx-odd 1\n 2\n\nd\u{fffd}j\u{fffd}\n")
    );
    assert_eq!(repo.run(&["log", "-1", "--format=%an %s"]), "René déjà\n");
    assert_eq!(repo.read("a"), b"caf\xe9\n");

    // And a name in the history is found whatever its encoding.
    let filter = HistoryFilter {
        identities: vec![IdentityChange {
            name: Some("rené".to_owned()),
            new_name: Some("Renée".to_owned()),
            ..IdentityChange::default()
        }],
        ..HistoryFilter::default()
    };
    filtered(&repo, filter).await;
    assert_eq!(repo.run(&["log", "-1", "--format=%an %s"]), "Renée déjà\n");
}

#[tokio::test]
async fn dropping_a_commit_changes_descendants_and_worktree() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1\n2\n3\n4\n5\n6\n7\n8\n9\n", "root");
    repo.write("dir/new é", "x");
    let target = repo.commit_file("a", "1 changed\n2\n3\n4\n5\n6\n7\n8\n9\n", "to drop");
    let same_file = repo.commit_file(
        "a",
        "1 changed\n2\n3\n4\n5\n6\n7\n8\n9 changed\n",
        "same file",
    );
    repo.commit_file("other", "x", "other file");
    repo.write("local", "untracked");
    repo.write("other", "modified");

    let plan = planned(&repo, &drop_commit(&target), &RewriteOptions::default()).await;
    assert_eq!((plan.commits, plan.dropped), (3, 1));
    assert!(plan.worktrees[0].content_changed && plan.worktrees[0].is_current);
    let outcome = apply_plan(
        &repo,
        &drop_commit(&target),
        &RewriteOptions::default(),
        &plan,
    )
    .await;
    assert_eq!(map(&outcome)[&target], Vec::<String>::new());
    assert_eq!(subjects(&repo, "main"), ["other file", "same file", "root"]);
    assert_eq!(repo.read("a"), b"1\n2\n3\n4\n5\n6\n7\n8\n9 changed\n");
    assert!(!repo.exists("dir"));
    // Local changes are still there, and nothing else is.
    assert_eq!(status(&repo), " M other\n?? local\n");
    assert_eq!(
        repo.run(&[
            "show",
            "--format=",
            "--numstat",
            &map(&outcome)[&same_file][0]
        ]),
        "1\t1\ta\n"
    );
}

#[tokio::test]
async fn dropping_the_root_and_the_tip() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let root = repo.commit_file("a", "1", "root");
    repo.commit_file("b", "1", "second");
    let tip = repo.commit_file("c", "1", "third");
    rewritten(&repo, &drop_commit(&tip)).await;
    assert_eq!(subjects(&repo, "main"), ["second", "root"]);
    rewritten(&repo, &drop_commit(&root)).await;
    assert_eq!(subjects(&repo, "main"), ["second"]);
    assert_eq!(files(&repo, "main"), ["b"]);
    assert_eq!(status(&repo), "");
    assert_eq!(
        refused(&repo, &drop_commit("main"), &RewriteOptions::default()).await,
        RewriteRefusal::NothingLeft {
            name: "refs/heads/main".to_owned()
        }
    );
}

#[tokio::test]
async fn conflicts_name_the_commit_and_change_nothing() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("é a", "1\n", "root");
    let target = repo.commit_file("é a", "2\n", "to drop");
    repo.commit_file("b", "1\n", "fine");
    let culprit = repo.commit_file("é a", "3\n", "depends on it");
    repo.commit_file("b", "2\n", "last");
    repo.write("b", "dirty");
    assert_eq!(
        refused(&repo, &drop_commit(&target), &RewriteOptions::default()).await,
        RewriteRefusal::Conflict {
            commit: culprit,
            paths: vec![path("é a")]
        }
    );
}

#[tokio::test]
async fn a_change_done_again_later_survives() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1\n", "root");
    let target = repo.commit_file("a", "2\n", "to drop");
    let revert = repo.commit_file("a", "1\n", "revert");
    repo.commit_file("a", "2\n", "again");
    let plan = planned(&repo, &drop_commit(&target), &RewriteOptions::default()).await;
    assert_eq!(plan.emptied, [revert]);
    assert!(!plan.worktrees[0].content_changed);
    apply_plan(
        &repo,
        &drop_commit(&target),
        &RewriteOptions::default(),
        &plan,
    )
    .await;
    assert_eq!(subjects(&repo, "main"), ["again", "revert", "root"]);
    assert_eq!(show(&repo, "main:a"), "2\n");
}

#[tokio::test]
async fn emptied_commits_can_be_dropped_but_not_those_already_empty() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1\n", "root");
    let target = repo.commit_file("a", "2\n", "to drop");
    repo.commit("empty");
    repo.commit_file("a", "1\n", "revert");
    let options = RewriteOptions {
        emptied: Some(EmptiedCommits::Drop),
        ..RewriteOptions::default()
    };
    rewrite_with(&repo, &drop_commit(&target), &options).await;
    assert_eq!(subjects(&repo, "main"), ["empty", "root"]);
}

#[tokio::test]
async fn renames_are_followed_when_replaying() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let content: String = (0..30).map(|line| format!("line {line}\n")).collect();
    repo.commit_file("old name", &content, "root");
    let edited = content.replace("line 3\n", "line three\n");
    let target = repo.commit_file("old name", &edited, "to drop");
    repo.run(&["mv", "old name", "new name"]);
    repo.commit("rename");
    repo.commit_file("other", "x", "last");
    rewritten(&repo, &drop_commit(&target)).await;
    assert_eq!(files(&repo, "main"), ["new name", "other"]);
    assert_eq!(show(&repo, "main:new name"), content);
    assert_eq!(status(&repo), "");
}

#[tokio::test]
async fn merges_keep_their_resolution() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("start", "1\n", "start");
    let target = repo.commit_file("dropped", "1\n", "to drop");
    repo.diverge();
    assert_eq!(repo.try_run(&["merge", "theirs"]).code, 1);
    repo.write("file.txt", "first\nresolved by hand\nlast\n");
    repo.write("evil", "only in the merge");
    let merge = repo.commit_all("merge");
    repo.commit_file("after", "1", "after");

    let outcome = rewritten(&repo, &drop_commit(&target)).await;
    let merge = &map(&outcome)[&merge][0];
    assert_eq!(
        show(&repo, &format!("{merge}:file.txt")),
        "first\nresolved by hand\nlast\n"
    );
    assert_eq!(files(&repo, merge), ["evil", "file.txt", "start"]);
    assert_eq!(repo.rev(&format!("{merge}^2")), repo.rev("theirs"));
    assert_eq!(files(&repo, "theirs"), ["file.txt", "start"]);
    assert_eq!(status(&repo), "");
}

#[tokio::test]
async fn a_merge_that_resolved_the_dropped_change_conflicts() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("file.txt", "base\n", "root");
    repo.branch("theirs");
    repo.commit_file("file.txt", "theirs\n", "their change");
    repo.switch("main");
    let target = repo.commit_file("file.txt", "ours\n", "our change");
    assert_eq!(repo.try_run(&["merge", "theirs"]).code, 1);
    repo.write("file.txt", "both\n");
    let merge = repo.commit_all("merge");
    assert_eq!(
        refused(&repo, &drop_commit(&target), &RewriteOptions::default()).await,
        RewriteRefusal::Conflict {
            commit: merge.clone(),
            paths: vec![path("file.txt")]
        }
    );
    // Changes of a merge cannot be chosen, but its message can.
    for rewrite in [
        drop_commit(&merge),
        Rewrite::SplitCommit {
            commit: rev(&merge),
            parts: vec![part("x", vec![whole("file.txt")])],
            rest_message: None,
        },
    ] {
        assert_eq!(
            refused(&repo, &rewrite, &RewriteOptions::default()).await,
            RewriteRefusal::MergeCommit {
                commit: merge.clone()
            }
        );
    }
    rewritten(&repo, &reword(&merge, "new merge message")).await;
    assert_eq!(
        repo.run(&["log", "-1", "--format=%s %p"])
            .split(' ')
            .count(),
        5
    );
}

#[tokio::test]
async fn a_branch_left_without_its_only_commit() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let root = repo.commit_file("a", "1", "root");
    repo.branch("topic");
    let target = repo.commit_file("t", "1", "on topic");
    repo.switch("main");
    let merge = repo.merge(&["topic"]);
    let plan = planned(&repo, &drop_commit(&target), &RewriteOptions::default()).await;
    assert_eq!(plan.emptied, [merge]);
    apply_plan(
        &repo,
        &drop_commit(&target),
        &RewriteOptions::default(),
        &plan,
    )
    .await;
    assert_eq!(repo.rev("topic"), root);
    assert_eq!(repo.rev("main^"), root);
    assert_eq!(files(&repo, "main"), ["a"]);
}

#[tokio::test]
async fn files_and_directories_that_swap_names() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("x", "file\n", "root");
    let target = repo.commit_file("other/a", "1\n", "to drop");
    repo.delete("x");
    repo.commit_file("x/y/z", "nested\n", "x becomes a directory");
    fs::remove_dir_all(repo.path().join("other")).unwrap();
    let conflict = repo.commit_file("other", "file now\n", "other becomes a file");
    assert!(
        matches!(
            plan(
                &repo.git().await,
                &drop_commit(&target),
                &RewriteOptions::default()
            )
            .await
            .unwrap(),
            PlanResult::Ready { .. }
        ),
        "{conflict}"
    );
    rewritten(&repo, &drop_commit(&target)).await;
    assert_eq!(files(&repo, "main"), ["other", "x/y/z"]);
    assert_eq!(status(&repo), "");
}

#[tokio::test]
async fn splitting_by_file_and_by_line() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1\n2\n3\n", "root");
    repo.write("b é", "new\nfile\n");
    repo.write("c", b"\xff\0binary");
    let target = repo.commit_file("a", "one\n2\n3\nfour\n", "all at once");
    repo.commit_file("after", "x", "after");
    let trees = (tree(&repo, "main~1"), tree(&repo, "main"));
    let rewrite = Rewrite::SplitCommit {
        commit: rev(&target),
        parts: vec![
            part(
                "first line",
                vec![lines(&repo, &target, "a", &["-1", "+one"]).await],
            ),
            part(
                "binary and one line",
                vec![whole("c"), lines(&repo, &target, "b é", &["+new"]).await],
            ),
        ],
        rest_message: Some("the rest".to_owned()),
    };
    let outcome = rewritten(&repo, &rewrite).await;
    let new = &map(&outcome)[&target];
    assert_eq!(new.len(), 3);
    assert_eq!(
        subjects(&repo, "main"),
        [
            "after",
            "the rest",
            "binary and one line",
            "first line",
            "root"
        ]
    );
    assert_eq!(show(&repo, &format!("{}:a", new[0])), "one\n2\n3\n");
    assert_eq!(files(&repo, &new[0]), ["a"]);
    assert_eq!(show(&repo, &format!("{}:b é", new[1])), "new\n");
    assert_eq!(files(&repo, &new[1]), ["a", "b é", "c"]);
    assert_eq!((tree(&repo, "main~1"), tree(&repo, "main")), trees);
    assert_eq!(status(&repo), "");
}

#[tokio::test]
async fn splitting_the_root_with_a_rename_and_a_mode() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.write("a", "1\n");
    repo.write("b", "1\n");
    let root = repo.commit_all("root");
    let content: String = (0..20).map(|line| format!("{line}\n")).collect();
    repo.commit_file("old", &content, "file");
    repo.run(&["mv", "old", "new"]);
    repo.run(&["update-index", "--chmod=+x", "a"]);
    let renamed = repo.commit("rename and mode");
    repo.run(&["reset", "--hard", "--quiet"]);
    let last = tree(&repo, "main");

    let split = |commit: &str, name: &str| Rewrite::SplitCommit {
        commit: rev(commit),
        parts: vec![part("part", vec![whole(name)])],
        rest_message: None,
    };
    let outcome = rewritten(&repo, &split(&renamed, "new")).await;
    let new = &map(&outcome)[&renamed];
    assert_eq!(files(&repo, &new[0]), ["a", "b", "new"]);
    assert!(repo.run(&["ls-tree", &new[0], "a"]).starts_with("100644"));
    rewritten(&repo, &split(&root, "b")).await;
    assert_eq!(files(&repo, "main~4"), ["b"]);
    assert_eq!(
        subjects(&repo, "main"),
        ["rename and mode", "part", "file", "root", "part"]
    );
    assert_eq!(tree(&repo, "main"), last);

    // Neither nothing, nor everything, nor a file that did not change.
    let git = repo.git().await;
    for (rewrite, kind) in [
        (split("main~4", "b"), GitErrorKind::InvalidInput),
        (split("main~2", "a"), GitErrorKind::PathNotFound),
        (
            Rewrite::SplitCommit {
                commit: rev("main"),
                parts: vec![],
                rest_message: None,
            },
            GitErrorKind::InvalidInput,
        ),
    ] {
        let error = plan(&git, &rewrite, &RewriteOptions::default())
            .await
            .unwrap_err();
        assert_eq!(error.kind, kind);
    }
}

#[tokio::test]
async fn moving_changes_to_an_ancestor() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1\n2\n3\n", "root");
    let to = repo.commit_file("b", "1\n", "to");
    repo.commit_file("c", "1\n", "between");
    repo.write("b", "1\nfix\n");
    let from = repo.commit_file("a", "1\ntwo\n3\n", "from");
    repo.commit_file("d", "1\n", "after");
    let last = tree(&repo, "main");
    let rewrite = Rewrite::MoveChanges {
        from: rev(&from),
        to: rev(&to),
        changes: vec![whole("b")],
    };
    let outcome = rewritten(&repo, &rewrite).await;
    let map = map(&outcome);
    assert_eq!(show(&repo, &format!("{}:b", map[&to][0])), "1\nfix\n");
    assert_eq!(
        repo.run(&["show", "--format=", "--name-only", &map[&from][0]]),
        "a\n"
    );
    assert_eq!(tree(&repo, "main"), last);
    assert_eq!(status(&repo), "");
}

#[tokio::test]
async fn moving_lines_to_a_descendant() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1\n2\n3\n4\n5\n6\n7\n8\n9\n", "root");
    let from = repo.commit_file("a", "one\n2\n3\n4\n5\n6\n7\n8\nnine\n", "from");
    repo.commit_file("b", "1", "between");
    let to = repo.commit_file("c", "1", "to");
    repo.branch("side");
    repo.commit_file("s", "1", "side");
    repo.switch("main");
    let last = tree(&repo, "main");
    let rewrite = Rewrite::MoveChanges {
        from: rev(&from),
        to: rev(&to),
        changes: vec![lines(&repo, &from, "a", &["-9", "+nine"]).await],
    };
    let outcome = rewritten(&repo, &rewrite).await;
    let map = map(&outcome);
    assert_eq!(
        show(&repo, &format!("{}:a", map[&from][0])),
        "one\n2\n3\n4\n5\n6\n7\n8\n9\n"
    );
    assert_eq!(
        repo.run(&["show", "--format=", "--name-only", &map[&to][0]]),
        "a\nc\n"
    );
    assert_eq!(tree(&repo, "main"), last);

    // Not between unrelated commits, nor when a commit in between depends on the change.
    repo.run(&["switch", "--quiet", "--orphan", "alone"]);
    let alone = repo.commit_file("z", "1", "alone");
    let rewrite = Rewrite::MoveChanges {
        from: rev("main"),
        to: rev(&alone),
        changes: vec![whole("c")],
    };
    assert!(matches!(
        refused(&repo, &rewrite, &RewriteOptions::default()).await,
        RewriteRefusal::UnrelatedCommits { .. }
    ));
}

#[tokio::test]
async fn moving_everything_empties_the_commit() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let to = repo.commit_file("a", "1\n", "to");
    let from = repo.commit_file("a", "2\n", "from");
    let rewrite = Rewrite::MoveChanges {
        from: rev(&from),
        to: rev(&to),
        changes: vec![whole("a")],
    };
    let plan = planned(&repo, &rewrite, &RewriteOptions::default()).await;
    assert_eq!(plan.emptied, std::slice::from_ref(&from));
    let options = RewriteOptions {
        emptied: Some(EmptiedCommits::Drop),
        ..RewriteOptions::default()
    };
    rewrite_with(&repo, &rewrite, &options).await;
    assert_eq!(subjects(&repo, "main"), ["to"]);
    assert_eq!(show(&repo, "main:a"), "2\n");

    let from = repo.commit_file("a", "3\n", "from");
    let culprit = repo.commit_file("a", "4\n", "between");
    let to = repo.commit_file("b", "1\n", "to");
    let rewrite = Rewrite::MoveChanges {
        from: rev(&from),
        to: rev(&to),
        changes: vec![whole("a")],
    };
    assert_eq!(
        refused(&repo, &rewrite, &options).await,
        RewriteRefusal::Conflict {
            commit: culprit,
            paths: vec![path("a")]
        }
    );
}

#[tokio::test]
async fn scopes_tags_and_what_keeps_old_commits() {
    let sandbox = Sandbox::new();
    let origin = sandbox.bare("origin");
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "root");
    let target = repo.commit_file("b", "1", "target");
    repo.run(&["tag", "light"]);
    repo.run(&["tag", "-a", "-m", "annotated é", "v1"]);
    repo.run(&["tag", "-a", "-m", "nested", "v1-nested", "v1"]);
    repo.run(&["remote", "add", "origin", origin.path().to_str().unwrap()]);
    repo.run(&["push", "--quiet", "origin", "main"]);
    repo.branch("other");
    repo.commit_file("c", "1", "not pushed");
    repo.write("b", "stashed");
    repo.run(&["stash", "push", "--quiet"]);
    repo.run(&["update-ref", "refs/jsi-git/undo/1", "HEAD"]);
    repo.run(&["symbolic-ref", "refs/heads/alias", "refs/heads/main"]);

    let plan = planned(&repo, &reword(&target, "x"), &RewriteOptions::default()).await;
    let names: Vec<_> = plan
        .refs
        .iter()
        .map(|reference| &reference.name[..])
        .collect();
    assert_eq!(names, ["refs/heads/other", "refs/heads/main"]);
    assert_eq!((plan.commits, plan.published_commits), (2, 1));
    assert_eq!(plan.published_refs, ["refs/remotes/origin/main"]);
    assert_eq!(
        plan.retained_refs,
        ["refs/tags/light", "refs/tags/v1", "refs/tags/v1-nested"]
    );
    assert_eq!(plan.stashes, ["stash@{0}"]);

    // Only one branch.
    let options = RewriteOptions {
        scope: Some(RewriteScope::Refs {
            names: vec![FullRefName::new("refs/heads/main").unwrap()],
        }),
        ..RewriteOptions::default()
    };
    let old_other = repo.rev("other");
    rewrite_with(&repo, &reword(&target, "only main"), &options).await;
    assert_eq!(repo.rev("other"), old_other);
    assert_eq!(repo.rev("alias"), repo.rev("main"));
    assert_eq!(subjects(&repo, "main"), ["only main", "root"]);
    // The commit is no longer in this scope.
    assert_eq!(
        refused(&repo, &reword(&target, "again"), &options).await,
        RewriteRefusal::NotInScope {
            commit: target.clone()
        }
    );

    let options = RewriteOptions {
        scope: Some(RewriteScope::BranchesAndTags),
        ..RewriteOptions::default()
    };
    rewrite_with(&repo, &reword(&target, "with tags"), &options).await;
    assert_eq!(repo.rev("v1^{commit}"), repo.rev("other~1"));
    assert_eq!(repo.rev("v1-nested^{commit}"), repo.rev("other~1"));
    assert_eq!(repo.rev("light"), repo.rev("other~1"));
    assert!(raw(&repo, "v1").ends_with("\nannotated é\n"));
    // The stash still applies.
    repo.run(&["stash", "pop", "--quiet"]);
    assert_eq!(repo.read("b"), b"stashed");
    assert_eq!(
        repo.run(&["rev-list", "--count", "refs/jsi-git/undo/1"]),
        "3\n"
    );

    let missing = RewriteOptions {
        scope: Some(RewriteScope::Refs {
            names: vec![FullRefName::new("refs/heads/nope").unwrap()],
        }),
        ..RewriteOptions::default()
    };
    let error = plan_error(&repo, &reword("HEAD", "x"), &missing).await;
    assert_eq!(error, GitErrorKind::RevisionNotFound);
}

async fn plan_error(repo: &TestRepo, rewrite: &Rewrite, options: &RewriteOptions) -> GitErrorKind {
    plan(&repo.git().await, rewrite, options)
        .await
        .unwrap_err()
        .kind
}

#[tokio::test]
async fn signatures_are_announced_and_removed() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let root = repo.commit_file("a", "1", "root");
    let tree = tree(&repo, "HEAD");
    let person = "A <a@x> 1 +0000";
    let signature = "-----BEGIN PGP SIGNATURE-----\n \n abc\n -----END PGP SIGNATURE-----";
    let signed = format!(
        "tree {tree}\nparent {root}\nauthor {person}\ncommitter {person}\ngpgsig {signature}\n\nsigned\n"
    );
    let signed = repo.run_with_stdin(
        &["hash-object", "-w", "-t", "commit", "--stdin"],
        signed.as_bytes(),
    );
    let signed = signed.trim();
    repo.run(&["reset", "--hard", "--quiet", signed]);
    let tag = format!(
        "object {signed}\ntype commit\ntag v1\ntagger {person}\n\nrelease\n-----BEGIN SSH SIGNATURE-----\nabc\n-----END SSH SIGNATURE-----\n"
    );
    let tag = repo.run_with_stdin(
        &["hash-object", "-w", "-t", "tag", "--stdin"],
        tag.as_bytes(),
    );
    repo.run(&["update-ref", "refs/tags/v1", tag.trim()]);

    // What does not change keeps its signature.
    repo.commit_file("b", "1", "after");
    let unaffected = Rewrite::FilterHistory {
        filter: remove(&["b"]),
    };
    let plan = planned(&repo, &unaffected, &RewriteOptions::default()).await;
    assert_eq!((plan.signed_commits, plan.signed_tags.len()), (0, 0));

    let options = RewriteOptions {
        scope: Some(RewriteScope::BranchesAndTags),
        ..RewriteOptions::default()
    };
    let rewrite = reword(&root, "new root");
    let plan = planned(&repo, &rewrite, &options).await;
    assert_eq!(plan.signed_commits, 1);
    assert_eq!(plan.signed_tags, ["refs/tags/v1"]);
    apply_plan(&repo, &rewrite, &options, &plan).await;
    assert!(!raw(&repo, "main~1").contains("gpgsig"));
    assert!(raw(&repo, "main~1").ends_with("\nsigned\n"));
    assert!(raw(&repo, "v1").ends_with("\nrelease\n"));
}

#[tokio::test]
async fn local_changes_in_the_way() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1\n", "root");
    let target = repo.commit_file("a", "2\n", "to drop");
    let options = RewriteOptions::default();
    for staged in [false, true] {
        repo.write("a", "local\n");
        if staged {
            repo.stage_all();
        }
        let refusal = refused(&repo, &drop_commit(&target), &options).await;
        let RewriteRefusal::DirtyWorktree { worktree, detail } = refusal else {
            panic!("{refusal:?}");
        };
        assert!(worktree.ends_with("/repo"), "{worktree}");
        assert!(detail.contains("'a'"), "{detail}");
        // Files do not matter when their content stays the same.
        planned(&repo, &reword(&target, "x"), &options).await;
        repo.run(&["reset", "--hard", "--quiet"]);
    }
    // A file only touched is not modified.
    repo.write("a", "2\n");
    rewritten(&repo, &drop_commit(&target)).await;
    assert_eq!(repo.read("a"), b"1\n");
}

/// Git compares times in seconds: only the date of the index tells that such a file can have changed.
#[tokio::test]
async fn local_changes_within_a_second_are_in_the_way() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.run(&["config", "core.checkStat", "minimal"]);
    repo.run(&["config", "core.trustCtime", "false"]);
    repo.commit_file("a", "1", "root");
    let target = repo.commit_file("a", "2", "to drop");
    let second = std::time::SystemTime::now() - std::time::Duration::from_secs(100);
    let set_time = |name: &str| {
        let file = fs::File::options().write(true).open(repo.path().join(name));
        file.unwrap().set_modified(second).unwrap();
    };
    set_time("a");
    repo.run(&["update-index", "--refresh"]);
    repo.write("a", "3");
    set_time("a");
    set_time(".git/index");
    // Not `refused`: its `git status` would mark the file as modified in the index.
    let git = repo.git().await;
    let result = plan(&git, &drop_commit(&target), &RewriteOptions::default()).await;
    assert!(
        matches!(
            result,
            Ok(PlanResult::Refused {
                reason: RewriteRefusal::DirtyWorktree { .. }
            })
        ),
        "{result:?}"
    );
    assert_eq!(repo.read("a"), b"3");
}

#[tokio::test]
async fn linked_worktrees_follow() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1\n", "root");
    let target = repo.commit_file("b", "1\n", "to drop");
    repo.commit_file("c", "1\n", "last");
    repo.run(&["worktree", "add", "--quiet", "-b", "linked", "../linked é"]);
    repo.run(&["worktree", "add", "--quiet", "--detach", "../detached"]);
    repo.run(&["worktree", "add", "--quiet", "-b", "gone", "../gone"]);
    let linked = sandbox.at(sandbox.path().join("linked é"));
    let detached = sandbox.at(sandbox.path().join("detached"));
    fs::remove_dir_all(sandbox.path().join("gone")).unwrap();
    linked.write("c", "local\n");
    linked.write("b", "in the way\n");

    let refusal = refused(&repo, &drop_commit(&target), &RewriteOptions::default()).await;
    assert!(
        matches!(&refusal, RewriteRefusal::DirtyWorktree { worktree, .. } if worktree.ends_with("linked é")),
        "{refusal:?}"
    );
    linked.write("b", "1\n");

    // From one of the linked worktrees.
    let plan = planned(&detached, &drop_commit(&target), &RewriteOptions::default()).await;
    let worktrees: Vec<_> = plan
        .worktrees
        .iter()
        .map(|worktree| {
            (
                worktree.branch.as_deref(),
                worktree.is_current,
                worktree.is_missing,
            )
        })
        .collect();
    assert_eq!(worktrees.len(), 4);
    for expected in [
        (Some("main"), false, false),
        (Some("linked"), false, false),
        (None, true, false),
        (Some("gone"), false, true),
    ] {
        assert!(worktrees.contains(&expected), "{worktrees:?}");
    }
    assert!(
        plan.refs
            .iter()
            .any(|reference| reference.kind == RewrittenRefKind::DetachedHead)
    );
    apply_plan(
        &detached,
        &drop_commit(&target),
        &RewriteOptions::default(),
        &plan,
    )
    .await;
    for worktree in [&repo, &linked, &detached] {
        assert_eq!(subjects(worktree, "HEAD"), ["last", "root"]);
        assert!(!worktree.exists("b"));
    }
    assert_eq!(status(&repo), "");
    assert_eq!(status(&detached), "");
    assert_eq!(status(&linked), " M c\n");
    assert_ne!(detached.try_run(&["symbolic-ref", "-q", "HEAD"]).code, 0);

    // And the detached one from the main one.
    rewritten(&repo, &reword("HEAD", "renamed")).await;
    assert_eq!(subjects(&detached, "HEAD"), ["renamed", "root"]);
}

#[tokio::test]
async fn operations_in_progress_are_not_disturbed() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.conflicting_merge();
    assert!(matches!(
        refused(&repo, &reword("main", "x"), &RewriteOptions::default()).await,
        RewriteRefusal::OperationInProgress { .. }
    ));
    assert_eq!(
        purge(&repo.git().await, &[]).await.unwrap_err().kind,
        GitErrorKind::OperationInProgress
    );
}

#[tokio::test]
async fn plans_expire() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "one");
    let target = repo.commit_file("b", "1", "two");
    let options = RewriteOptions::default();
    let rewrite = reword(&target, "x");
    let plan = planned(&repo, &rewrite, &options).await;
    let git = repo.git().await;

    // Another request.
    let before = state(&repo)[0].clone();
    let result = execute(&git, &reword(&target, "y"), &options, &plan)
        .await
        .unwrap();
    assert_eq!(
        result,
        RewriteResult::Refused {
            reason: RewriteRefusal::PlanOutdated
        }
    );
    // One more branch.
    repo.run(&["branch", "new"]);
    let result = execute(&git, &rewrite, &options, &plan).await.unwrap();
    assert_eq!(
        result,
        RewriteResult::Refused {
            reason: RewriteRefusal::PlanOutdated
        }
    );
    repo.run(&["branch", "-D", "new"]);
    assert_eq!(state(&repo)[0], before);
    // The branch moved.
    repo.commit_file("c", "1", "three");
    let before = state(&repo);
    let result = execute(&git, &rewrite, &options, &plan).await.unwrap();
    assert_eq!(
        result,
        RewriteResult::Refused {
            reason: RewriteRefusal::RefsMoved {
                names: vec!["refs/heads/main".to_owned()]
            }
        }
    );
    assert_eq!(state(&repo), before);
}

#[cfg(unix)]
#[tokio::test]
async fn everything_goes_back_if_a_ref_cannot_move() {
    use std::os::unix::fs::PermissionsExt;
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "one");
    let target = repo.commit_file("b", "1", "two");
    repo.branch("other");
    let options = RewriteOptions::default();
    let plan = planned(&repo, &drop_commit(&target), &options).await;
    let hook = ".git/hooks/reference-transaction";
    repo.write(hook, "#!/bin/sh\n[ \"$1\" != prepared ]\n");
    let permissions = std::fs::Permissions::from_mode(0o755);
    std::fs::set_permissions(repo.path().join(hook), permissions).unwrap();
    let refs = state(&repo)[0].clone();
    execute(&repo.git().await, &drop_commit(&target), &options, &plan)
        .await
        .unwrap_err();
    assert_eq!(state(&repo)[0], refs);
    assert!(repo.exists("b"));
    assert_eq!(status(&repo), "");
}

#[tokio::test]
async fn refs_go_back_if_files_cannot_be_updated() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "one");
    let target = repo.commit_file("b", "1", "two");
    repo.run(&["worktree", "add", "--quiet", "--detach", "../linked"]);
    let linked = sandbox.at(sandbox.path().join("linked"));
    let options = RewriteOptions::default();
    let plan = planned(&repo, &drop_commit(&target), &options).await;
    let refs = state(&repo)[0].clone();
    repo.write(".git/worktrees/linked/index.lock", "");
    let error = execute(&repo.git().await, &drop_commit(&target), &options, &plan)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::LockHeld);
    repo.delete(".git/worktrees/linked/index.lock");
    assert_eq!(state(&repo)[0], refs);
    for worktree in [&repo, &linked] {
        assert_eq!(worktree.rev("HEAD"), target);
        assert_eq!(status(worktree), "");
        assert!(worktree.exists("b"));
    }
    apply_plan(&repo, &drop_commit(&target), &options, &plan).await;
}

#[tokio::test]
async fn octopus_merges() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "root");
    let mut target = String::new();
    for name in ["x", "y", "z"] {
        repo.run(&["switch", "--quiet", "-c", name, "main"]);
        repo.commit_file(name, "1", name);
        target = repo.commit_file(&format!("{name}2"), "1", "second");
    }
    repo.switch("main");
    repo.merge(&["x", "y", "z"]);
    rewritten(&repo, &drop_commit(&target)).await;
    assert_eq!(files(&repo, "main"), ["a", "x", "x2", "y", "y2", "z"]);
    let parents = repo.run(&["log", "-1", "--format=%P"]);
    assert_eq!(parents.split_whitespace().count(), 4);
    filtered(&repo, remove(&["y", "y2"])).await;
    let parents = repo.run(&["log", "-1", "--format=%P"]);
    assert_eq!(parents.split_whitespace().count(), 3);
    assert_eq!(files(&repo, "main"), ["a", "x", "x2", "z"]);
}

#[tokio::test]
async fn removing_paths_from_all_branches() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let kept = repo.commit_file("a", "1", "root");
    repo.write("deep/dir/secret é.txt", "x");
    repo.write("deep/build/out", "x");
    repo.commit_file("b", "1", "adds a secret");
    repo.commit_file("deep/dir/secret é.txt", "y", "only the secret");
    repo.commit("empty on purpose");
    repo.branch("topic");
    repo.write("x.log", "x");
    repo.commit_file("deep/dir/kept", "1", "topic");
    repo.switch("main");
    repo.commit_file("m", "1", "main");
    repo.merge(&["topic"]);
    repo.run(&["tag", "-a", "-m", "tag", "v1"]);
    repo.write("untracked", "x");

    let filter = HistoryFilter {
        remove_paths: vec![
            PathPattern::Path {
                path: path("deep/dir/secret é.txt"),
            },
            PathPattern::Glob {
                glob: PathGlob::new("*.log").unwrap(),
            },
            PathPattern::Glob {
                glob: PathGlob::new("build/").unwrap(),
            },
        ],
        ..HistoryFilter::default()
    };
    let plan = planned(
        &repo,
        &Rewrite::FilterHistory {
            filter: filter.clone(),
        },
        &RewriteOptions::default(),
    )
    .await;
    assert_eq!(
        plan.removed_paths,
        [
            path("deep/build"),
            path("deep/dir/secret é.txt"),
            path("x.log")
        ]
    );
    assert_eq!((plan.dropped, plan.emptied.len()), (1, 1));
    filtered(&repo, filter).await;
    assert_eq!(files(&repo, "main"), ["a", "b", "deep/dir/kept", "m"]);
    assert_eq!(files(&repo, "main~2"), ["a", "b"]);
    assert_eq!(repo.rev("v1^{commit}"), repo.rev("main"));
    let mut found = subjects(&repo, "main");
    found.sort();
    assert_eq!(
        found,
        [
            "Merge branch 'topic'",
            "adds a secret",
            "empty on purpose",
            "main",
            "root",
            "topic"
        ]
    );
    // What precedes the first change is the same commit.
    assert_eq!(repo.rev("main~4"), kept);
    assert_eq!(status(&repo), "?? untracked\n");
    assert!(!repo.exists("deep/build") && !repo.exists("x.log"));
    let all = repo.run(&["log", "--branches", "--tags", "--name-only", "--format="]);
    assert!(!all.contains("secret") && !all.contains("build"));
}

#[tokio::test]
async fn merges_that_have_nothing_left_to_merge() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "root");
    repo.branch("topic");
    repo.commit_file("big", "x", "only what is removed");
    repo.switch("main");
    repo.commit_file("b", "1", "main");
    repo.merge(&["topic"]);
    repo.commit_file("c", "1", "after");
    filtered(&repo, remove(&["big"])).await;
    assert_eq!(subjects(&repo, "main"), ["after", "main", "root"]);
    assert_eq!(subjects(&repo, "topic"), ["root"]);

    // A merge without fast-forward stays, because it was one before.
    repo.branch("feature");
    repo.commit_file("big", "x", "feature with big");
    repo.commit_file("d", "x", "feature");
    repo.switch("main");
    repo.merge(&["feature"]);
    filtered(&repo, remove(&["big"])).await;
    assert_eq!(
        subjects(&repo, "main")[..2],
        ["Merge branch 'feature'", "feature"]
    );
}

#[tokio::test]
async fn removing_large_files() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.write("big.bin", vec![b'x'; 2_000]);
    repo.commit_file("small", "1", "root");
    repo.write("big.bin", "small now");
    repo.commit_file("limit", vec![b'y'; 1_000], "second");
    let filter = HistoryFilter {
        remove_larger_than: Some(1_000),
        ..HistoryFilter::default()
    };
    let rewrite = Rewrite::FilterHistory {
        filter: filter.clone(),
    };
    let plan = planned(&repo, &rewrite, &RewriteOptions::default()).await;
    assert_eq!(plan.removed_paths, [path("big.bin")]);
    filtered(&repo, filter).await;
    assert_eq!(files(&repo, "main~1"), ["small"]);
    assert_eq!(files(&repo, "main"), ["big.bin", "limit", "small"]);
}

#[tokio::test]
async fn replacing_a_secret_everywhere_without_showing_it() {
    const SECRET: &str = "hunter2 it's\nsecret";
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "root");
    repo.write(
        "latin",
        [&b"\xe9 "[..], SECRET.as_bytes(), b" \xff\r\n"].concat(),
    );
    repo.write("binary", [&b"\0"[..], SECRET.as_bytes()].concat());
    repo.commit_file(
        "dir/config",
        format!("password={SECRET}"),
        &format!("add {SECRET}"),
    );
    repo.run(&["tag", "-a", "-m", &format!("tag {SECRET}"), "v1"]);
    repo.commit_file("dir/config", "password=", "remove it");

    let commands = Arc::new(Mutex::new(String::new()));
    let log = commands.clone();
    let git = repo.git().await.with_observer(Arc::new(move |record| {
        log.lock().unwrap().push_str(&format!("{record:?}"));
    }));
    let rewrite = Rewrite::FilterHistory {
        filter: replace(SECRET),
    };
    assert!(!format!("{rewrite:?}").contains("hunter2"));
    let options = RewriteOptions::default();
    let PlanResult::Ready { plan } = plan(&git, &rewrite, &options).await.unwrap() else {
        panic!("refused");
    };
    assert_eq!(plan.replaced_paths, [path("dir/config"), path("latin")]);
    assert_eq!(plan.skipped_paths, [path("binary")]);
    assert!(!serde_json::to_string(&plan).unwrap().contains("hunter2"));
    let result = execute(&git, &rewrite, &options, &plan).await.unwrap();
    assert!(matches!(result, RewriteResult::Done { .. }));
    let commands = commands.lock().unwrap();
    assert!(commands.contains("update-ref") && !commands.contains("hunter2"));

    assert_eq!(show(&repo, "main~1:dir/config"), "password=***REMOVED***");
    assert_eq!(repo.read("latin"), b"\xe9 ***REMOVED*** \xff\r\n");
    assert_eq!(
        repo.run(&["log", "-1", "--format=%B", "main~1"]),
        "add ***REMOVED***\n\n"
    );
    assert!(raw(&repo, "v1").ends_with("\ntag ***REMOVED***\n"));
    assert_eq!(status(&repo), "");
}

#[tokio::test]
async fn correcting_identities() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "one");
    repo.run(&[
        "-c",
        "user.name=Bob",
        "-c",
        "user.email=BOB@old",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "bob",
    ]);
    repo.run(&[
        "-c",
        "user.name=Robert",
        "-c",
        "user.email=bob@old",
        "tag",
        "-a",
        "-m",
        "x",
        "v1",
    ]);
    let trees = repo.run(&["log", "--format=%T"]);
    let filter = HistoryFilter {
        identities: vec![
            IdentityChange {
                email: Some("bob@old".to_owned()),
                new_email: Some("bob@new".to_owned()),
                ..IdentityChange::default()
            },
            IdentityChange {
                name: Some("Robert".to_owned()),
                email: Some("bob@old".to_owned()),
                new_name: Some("Bob é".to_owned()),
                new_email: Some("tagger@new".to_owned()),
            },
        ],
        ..HistoryFilter::default()
    };
    let outcome = filtered(&repo, filter).await;
    assert_eq!(outcome.commits.len(), 1);
    assert_eq!(
        repo.run(&["log", "--format=%an %ae %cn %ce"]),
        "Bob bob@new Bob bob@new\nTest User test@example.com Test User test@example.com\n"
    );
    assert!(raw(&repo, "v1").contains("tagger Bob é <tagger@new>"));
    assert_eq!(repo.run(&["log", "--format=%T"]), trees);

    let invalid = HistoryFilter {
        identities: vec![IdentityChange {
            name: Some("x".to_owned()),
            ..IdentityChange::default()
        }],
        ..HistoryFilter::default()
    };
    let rewrite = Rewrite::FilterHistory { filter: invalid };
    assert_eq!(
        plan_error(&repo, &rewrite, &RewriteOptions::default()).await,
        GitErrorKind::InvalidInput
    );
}

#[tokio::test]
async fn moving_into_a_directory_and_back() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "root");
    repo.commit_file("sub/b", "1", "sub");
    repo.commit_file("a", "2", "not in sub");
    let old = repo.run(&["log", "--format=%T"]);
    filtered(
        &repo,
        HistoryFilter {
            directory: Some(DirectoryChange::MoveInto {
                path: path("lib/é"),
            }),
            ..HistoryFilter::default()
        },
    )
    .await;
    assert_eq!(files(&repo, "main"), ["lib/é/a", "lib/é/sub/b"]);
    assert_eq!(repo.read("lib/é/a"), b"2");
    assert!(!repo.exists("a"));
    assert_eq!(status(&repo), "");
    let extract = |name: &str| HistoryFilter {
        directory: Some(DirectoryChange::Extract { path: path(name) }),
        ..HistoryFilter::default()
    };
    filtered(&repo, extract("lib/é")).await;
    assert_eq!(repo.run(&["log", "--format=%T"]), old);

    // Only the commits about the directory remain, and the other branches disappear.
    repo.run(&["branch", "old", "main~2"]);
    let outcome = filtered(&repo, extract("sub/")).await;
    assert_eq!(subjects(&repo, "main"), ["sub"]);
    assert_eq!(files(&repo, "main"), ["b"]);
    assert!(
        outcome
            .refs
            .iter()
            .any(|reference| reference.name == "refs/heads/old" && reference.new.is_none())
    );
    let rewrite = Rewrite::FilterHistory {
        filter: extract("nowhere"),
    };
    assert!(matches!(
        refused(&repo, &rewrite, &RewriteOptions::default()).await,
        RewriteRefusal::NothingLeft { .. }
    ));
}

#[tokio::test]
async fn modes_symlinks_and_submodules_are_preserved() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let sub = sandbox.repo("sub");
    sub.commit_file("x", "1", "sub");
    repo.commit_file("removed", "1", "root");
    let blob = repo.run_with_stdin(&["hash-object", "-w", "--stdin"], b"target");
    repo.run(&[
        "update-index",
        "--add",
        "--cacheinfo",
        &format!("120000,{},link", blob.trim()),
    ]);
    repo.run(&[
        "update-index",
        "--add",
        "--cacheinfo",
        &format!("100755,{},script", blob.trim()),
    ]);
    repo.run(&[
        "update-index",
        "--add",
        "--cacheinfo",
        &format!("160000,{},module", sub.rev("HEAD")),
    ]);
    repo.commit("special");
    repo.run(&["reset", "--hard", "--quiet"]);
    repo.commit_file("last", "1", "last");
    let listing = |repo: &TestRepo| {
        repo.run(&["ls-tree", "-r", "main"])
            .lines()
            .filter(|line| !line.ends_with("removed"))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let before = listing(&repo);
    let mut filter = remove(&["removed"]);
    filter.replace_text = replace("nothing like this").replace_text;
    filtered(&repo, filter).await;
    assert_eq!(listing(&repo), before);
    rewritten(&repo, &drop_commit("main")).await;
    assert_eq!(repo.run(&["ls-tree", "main"]).lines().count(), 3);
}

#[tokio::test]
async fn hostile_configuration_changes_nothing() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let content: String = (0..30).map(|line| format!("line {line} \n")).collect();
    repo.commit_file("old é", &content, "root");
    let edited = content
        .replace("line 3 \n", "line three \n")
        .replace("line 20 \n", "line 20 \nadded \n");
    let target = repo.commit_file("old é", &edited, "target");
    repo.run(&["mv", "old é", "new é"]);
    repo.commit("rename");
    make_hostile(&sandbox);

    let split = Rewrite::SplitCommit {
        commit: rev(&target),
        parts: vec![part(
            "part",
            vec![lines(&repo, &target, "old é", &["+added "]).await],
        )],
        rest_message: None,
    };
    let last = tree(&repo, "main");
    let outcome = rewritten(&repo, &split).await;
    assert_eq!(tree(&repo, "main"), last);
    let added = map(&outcome)[&target][0].clone();
    rewritten(&repo, &drop_commit(&added)).await;
    assert_eq!(show(&repo, "main:new é"), edited.replace("added \n", ""));
    filtered(&repo, replace("line three")).await;
    assert!(show(&repo, "main:new é").contains("***REMOVED***"));
    assert_eq!(status(&repo), "");
}

#[tokio::test]
async fn sha256_bare_and_shallow_repositories() {
    let sandbox = Sandbox::new();
    let source = sandbox.init("source", &["--object-format=sha256"]);
    source.commit_file("a", "1\n", "root");
    let target = source.commit_file("b", "1\n", "to drop");
    source.commit_file("c", "1\n", "last");
    let url = format!(
        "file://{}",
        source.path().to_str().unwrap().replace('\\', "/")
    );
    sandbox
        .at(sandbox.path())
        .run(&["clone", "--quiet", "--bare", &url, "bare"]);
    let bare = sandbox.at(sandbox.path().join("bare"));
    let plan = planned(&bare, &drop_commit(&target), &RewriteOptions::default()).await;
    assert!(plan.worktrees.is_empty());
    apply_plan(
        &bare,
        &drop_commit(&target),
        &RewriteOptions::default(),
        &plan,
    )
    .await;
    filtered(&bare, remove(&["c"])).await;
    assert_eq!(files(&bare, "main"), ["a"]);

    sandbox
        .at(sandbox.path())
        .run(&["clone", "--quiet", "--depth=2", &url, "shallow"]);
    let shallow = sandbox.at(sandbox.path().join("shallow"));
    rewritten(&shallow, &reword("main", "tip")).await;
    assert_eq!(
        refused(
            &shallow,
            &reword("main~1", "boundary"),
            &RewriteOptions::default()
        )
        .await,
        RewriteRefusal::ShallowBoundary { commit: target }
    );
    let filter = Rewrite::FilterHistory {
        filter: remove(&["a"]),
    };
    assert!(matches!(
        refused(&shallow, &filter, &RewriteOptions::default()).await,
        RewriteRefusal::ShallowBoundary { .. }
    ));
}

#[cfg(unix)]
#[tokio::test]
async fn names_with_any_bytes() {
    let sandbox = Sandbox::new();
    // A separator of the list of object directories, and quotes.
    let repo = sandbox.repo("re:po \"é\"");
    repo.commit_file("root", "1", "root");
    repo.write("line\nbreak/\"é\"\t", "1\n2\n");
    let target = repo.commit_file("other", "1", "target");
    let tree = repo.run_with_stdin(
        &["mktree", "-z"],
        &[
            b"100644 blob ".to_vec(),
            repo.rev("main:other").into_bytes(),
            b"\tcaf\xe9\0".to_vec(),
        ]
        .concat(),
    );
    let commit = repo.run(&["commit-tree", "-p", "main", "-m", "bytes", tree.trim()]);
    repo.run(&["reset", "--hard", "--quiet", commit.trim()]);
    let rewrite = Rewrite::SplitCommit {
        commit: rev(&target),
        parts: vec![part("part", vec![whole("line\nbreak/\"é\"\t")])],
        rest_message: None,
    };
    rewritten(&repo, &rewrite).await;
    assert_eq!(files(&repo, "main~2"), ["line\nbreak/\"é\"\t", "root"]);
    let filter = HistoryFilter {
        remove_paths: vec![PathPattern::Path {
            path: RepoPath::new(b"caf\xe9".to_vec()).unwrap(),
        }],
        ..HistoryFilter::default()
    };
    let options = RewriteOptions {
        emptied: Some(EmptiedCommits::Keep),
        ..RewriteOptions::default()
    };
    rewrite_with(&repo, &Rewrite::FilterHistory { filter }, &options).await;
    assert!(files(&repo, "main").is_empty());
    assert_eq!(status(&repo), "");
}

#[tokio::test]
async fn long_histories() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.generate_history(5_000, 5);
    repo.run(&["reset", "--hard", "--quiet"]);
    let count = || -> usize {
        repo.run(&["rev-list", "--count", "main"])
            .trim()
            .parse()
            .unwrap()
    };
    let before = count();
    let root = repo.run(&["rev-list", "--max-parents=0", "main"]);
    let last = tree(&repo, "main");
    rewritten(&repo, &reword(root.trim(), "new root")).await;
    assert_eq!(tree(&repo, "main"), last);
    let mut names = files(&repo, "main");
    let outcome = filtered(&repo, remove(&[&names.remove(0)])).await;
    assert!(outcome.commits.len() > 4_000);
    let dropped = outcome
        .commits
        .iter()
        .filter(|commit| commit.new.is_empty())
        .count();
    assert_eq!(count(), before - dropped);
    assert_eq!(files(&repo, "main"), names);
}

#[tokio::test]
async fn purging_destroys_what_was_replaced_but_not_stashes() {
    let sandbox = Sandbox::new();
    let origin = sandbox.bare("origin");
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "root");
    let old = repo.commit_file("secret", "hunter2", "leak");
    let blob = repo.rev("HEAD:secret");
    repo.run(&["remote", "add", "origin", origin.path().to_str().unwrap()]);
    repo.run(&["push", "--quiet", "origin", "main"]);
    repo.run(&["worktree", "add", "--quiet", "--detach", "../linked"]);
    repo.run(&["update-ref", "refs/jsi-git/undo/1", "HEAD"]);
    repo.run(&["update-ref", "refs/jsi-git/undo/2", "HEAD"]);
    // What a restore point keeps besides its commit must not keep the old commits alive.
    repo.run(&["update-ref", "refs/jsi-git/keep/2/0", &old]);

    let outcome = filtered(&repo, replace("hunter2")).await;
    for content in ["first", "second"] {
        repo.write("a", content);
        repo.run(&["stash", "push", "--quiet", "-m", content]);
    }
    let olds: Vec<Revision> = outcome
        .commits
        .iter()
        .map(|commit| rev(&commit.old))
        .collect();
    let git = repo.git().await;
    let impact = purge_impact(&git, &olds).await.unwrap();
    assert_eq!(impact.restore_points, 2);
    assert_eq!(impact.kept_by, ["refs/remotes/origin/main"]);
    assert!(purge_impact(&git, &[rev("main")]).await.is_err());

    let result = purge(&git, &olds).await.unwrap();
    assert_eq!((result.restore_points, result.remaining), (2, vec![old]));
    assert_eq!(result.kept_by, ["refs/remotes/origin/main"]);

    repo.run(&["push", "--quiet", "--force", "origin", "main"]);
    let result = purge(&git, &olds).await.unwrap();
    assert!(result.remaining.is_empty() && result.kept_by.is_empty());
    assert_ne!(repo.try_run(&["cat-file", "-e", &blob]).code, 0);
    assert_eq!(repo.run(&["stash", "list"]).lines().count(), 2);
    repo.run(&["stash", "apply", "--quiet", "stash@{1}"]);
    assert_eq!(repo.read("a"), b"first");
    assert_eq!(repo.try_run(&["fsck", "--full", "--strict"]).code, 0);
}

#[tokio::test]
async fn operations_can_be_cancelled_and_spawned() {
    fn is_send<T: Send>(value: T) -> T {
        value
    }
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "one");
    let token = tokio_util::sync::CancellationToken::new();
    token.cancel();
    let git = repo.git().await.with_cancel(token);
    let options = RewriteOptions::default();
    let rewrite = Rewrite::FilterHistory {
        filter: remove(&["a"]),
    };
    let error = is_send(plan(&git, &rewrite, &options)).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::Cancelled);
}

/// Stores a commit as it is, with a date that git would not choose.
fn raw_commit(repo: &TestRepo, tree: &str, parents: &[&str], time: u64, rest: &[u8]) -> String {
    let mut data = format!("tree {tree}\n");
    for parent in parents {
        data.push_str(&format!("parent {parent}\n"));
    }
    data.push_str(&format!(
        "author A <a@b> {time} +0000\ncommitter A <a@b> {time} +0000\n"
    ));
    let data = [data.as_bytes(), rest].concat();
    let options = [
        "hash-object",
        "-t",
        "commit",
        "-w",
        "--stdin",
        "--literally",
    ];
    repo.run_with_stdin(&options, &data).trim().to_owned()
}

#[tokio::test]
async fn a_wrong_commit_graph_does_not_cut_the_history() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "a");
    let without = tree(&repo, "main");
    repo.commit_file("b", "1", "b");
    let with = tree(&repo, "main");
    // Git writes a wrong graph for a commit much older than its parent, then lists it first.
    let mut tip = raw_commit(&repo, &without, &[], 1_700_000_000, b"\nroot\n");
    for (time, tree) in [
        (8_589_934_592, &without),
        (1_700_000_000, &without),
        (1, &with),
        (1_700_000_000, &with),
    ] {
        tip = raw_commit(&repo, tree, &[&tip], time, b"\nnext\n");
        if time > 1_700_000_000 {
            repo.run(&["branch", "future", &tip]);
        }
    }
    repo.run(&["reset", "--quiet", "--hard", &tip]);
    repo.run(&["commit-graph", "write", "--reachable"]);
    let options = RewriteOptions {
        emptied: Some(EmptiedCommits::Keep),
        ..RewriteOptions::default()
    };
    let filter = remove(&["b"]);
    let count = |revision: &str| {
        let log = repo.run(&["-c", "core.commitGraph=false", "rev-list", revision]);
        log.lines().count()
    };
    let git = repo.git().await;
    // Not with the usual helpers: `git fsck` complains about the graph.
    for (rewrite, expected) in [
        (Rewrite::FilterHistory { filter }, 2),
        (reword("main~3", "far in the future"), 4),
    ] {
        assert_eq!(count("main"), 5);
        let plan = planned(&repo, &rewrite, &options).await;
        assert_eq!(plan.commits, expected);
        let result = execute(&git, &rewrite, &options, &plan).await.unwrap();
        assert!(matches!(result, RewriteResult::Done { .. }));
        assert_eq!(count("main"), 5);
    }
}

#[tokio::test]
async fn grafts_do_not_cut_the_history() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let root = repo.commit_file("a", "1", "root");
    let grafted = repo.commit_file("b", "1", "grafted");
    let last = repo.commit_file("c", "1", "last");
    repo.write(".git/info/grafts", format!("{grafted}\n"));
    let log = |revision: &str| repo.run(&["cat-file", "-p", revision]);
    let outcome = filtered(&repo, remove(&["c"])).await;
    assert_eq!(map(&outcome), HashMap::from([(last, vec![])]));
    assert_eq!(repo.rev("main"), grafted);
    rewritten(&repo, &reword("main", "new message")).await;
    assert!(log("main").contains(&format!("parent {root}")));
}

/// A commit that no ref designates, or contains.
#[tokio::test]
async fn detached_heads_are_rewritten_with_their_files() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("secret", "1", "leak");
    repo.commit_file("a", "1", "in a branch");
    repo.commit_file("b", "1", "tip");
    repo.run(&["worktree", "add", "--quiet", "--detach", "../linked"]);
    repo.run(&["checkout", "--quiet", "--detach", "main~1"]);
    let linked = sandbox.at(sandbox.path().join("linked"));
    let alone = linked.commit_file("c", "1", "in no branch");

    let outcome = filtered(&repo, remove(&["secret"])).await;
    assert!(map(&outcome).contains_key(&alone));
    assert_eq!(files(&repo, "HEAD"), ["a"]);
    assert_eq!(files(&linked, "HEAD"), ["a", "b", "c"]);
    for worktree in [&repo, &linked] {
        assert!(!worktree.exists("secret"));
        assert_eq!(status(worktree), "");
    }

    repo.run(&["update-ref", "--no-deref", "HEAD", &alone]);
    let impact = purge_impact(&repo.git().await, &[rev(&alone)]).await;
    assert_eq!(impact.unwrap().kept_by, ["HEAD"]);
}

#[tokio::test]
async fn extracting_a_directory_that_is_removed_leaves_nothing() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a/b/file", "1", "one");
    for remove in ["a", "a/b", "a/b/"] {
        let filter = HistoryFilter {
            remove_paths: vec![PathPattern::Path { path: path(remove) }],
            directory: Some(DirectoryChange::Extract { path: path("a/b") }),
            ..HistoryFilter::default()
        };
        let rewrite = Rewrite::FilterHistory { filter };
        assert_eq!(
            refused(&repo, &rewrite, &RewriteOptions::default()).await,
            RewriteRefusal::NothingLeft {
                name: "refs/heads/main".to_owned()
            }
        );
    }
}

#[tokio::test]
async fn messages_in_a_legacy_encoding_are_not_cut_at_a_nul() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "root");
    let rest = b"encoding ISO-8859-1\n\ncaf\xe9 \0 hunter2\n";
    let tip = raw_commit(&repo, &tree(&repo, "main"), &[&repo.rev("main")], 1, rest);
    repo.run(&["reset", "--quiet", "--hard", &tip]);
    let mut filter = replace("hunter2");
    filter.identities = vec![IdentityChange {
        email: Some("a@b".to_owned()),
        new_name: Some("B".to_owned()),
        ..IdentityChange::default()
    }];
    let rewrite = Rewrite::FilterHistory { filter };
    // Not with the usual helper: `git fsck` complains about the NUL.
    let plan = planned(&repo, &rewrite, &RewriteOptions::default()).await;
    let git = repo.git().await;
    let result = execute(&git, &rewrite, &RewriteOptions::default(), &plan).await;
    assert!(matches!(result, Ok(RewriteResult::Done { .. })));
    let commit = raw(&repo, "main");
    assert!(commit.contains("\0 ***REMOVED***\n"), "{commit:?}");
    assert!(commit.contains("author B <a@b>"), "{commit:?}");
    let error = plan_error(&repo, &reword("main", "new"), &RewriteOptions::default()).await;
    assert_eq!(error, GitErrorKind::Unsupported);
}

#[tokio::test]
async fn files_no_longer_tracked_are_in_the_way() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "one");
    repo.commit_file("b", "1", "two");
    // Its content is only in the worktree from now on.
    repo.run(&["rm", "--quiet", "--cached", "b"]);
    repo.write("b", "local");
    let rewrite = Rewrite::FilterHistory {
        filter: remove(&["b"]),
    };
    let reason = refused(&repo, &rewrite, &RewriteOptions::default()).await;
    assert!(
        matches!(reason, RewriteRefusal::DirtyWorktree { .. }),
        "{reason:?}"
    );
}

#[tokio::test]
async fn only_what_is_asked_changes_in_unusual_commits() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "root");
    // In another encoding, by people without a name.
    let data = format!(
        "tree {}\nauthor <a@b> 1 +0000\ncommitter  <> 2 +0000\n",
        tree(&repo, "main")
    );
    let data = [data.as_bytes(), b"encoding ISO-8859-1\n\ncaf\xe9\n"].concat();
    let options = [
        "hash-object",
        "-t",
        "commit",
        "-w",
        "--stdin",
        "--literally",
    ];
    let tip = repo.run_with_stdin(&options, &data);
    repo.run(&["reset", "--quiet", "--hard", tip.trim()]);
    let options = RewriteOptions {
        keep_committer: true,
        ..RewriteOptions::default()
    };
    let git = repo.git().await;
    let mut commit = data.escape_ascii().to_string();
    for (changes, old, new) in [
        (
            CommitMetadata {
                author_date: Some(CommitDate {
                    time: 5,
                    utc_offset: 60,
                }),
                ..CommitMetadata::default()
            },
            "<a@b> 1 +0000",
            "<a@b> 5 +0100",
        ),
        (
            CommitMetadata {
                committer_date: Some(CommitDate {
                    time: 6,
                    utc_offset: 0,
                }),
                ..CommitMetadata::default()
            },
            "<> 2 +0000",
            "<> 6 +0000",
        ),
    ] {
        let rewrite = Rewrite::EditCommit {
            commit: rev("main"),
            changes,
        };
        let plan = planned(&repo, &rewrite, &options).await;
        execute(&git, &rewrite, &options, &plan).await.unwrap();
        commit = commit.replace(old, new);
        // The id depends on every byte.
        let expected = commit.replace("\\n", "\n").replace("\\xe9", "\u{fffd}");
        assert_eq!(raw(&repo, "main"), expected);
    }
}

#[cfg(unix)]
#[tokio::test]
async fn symbolic_links_to_nothing_are_removed() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    std::os::unix::fs::symlink("hunter2", repo.path().join("link")).unwrap();
    repo.commit_file("a", "1", "one");
    let mut filter = replace("hunter2");
    filter.replace_text[0].replace = Some(Secret::new(""));
    // Git cannot create a link without target.
    filtered(&repo, filter).await;
    assert_eq!(files(&repo, "main"), ["a"]);
    assert_eq!(status(&repo), "");
}

#[tokio::test]
async fn commits_that_other_tools_wrote_badly_are_left_alone() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let root = repo.commit_file("a", "1", "root");
    let blob = repo.rev("main:a");
    let raw_blob: Vec<u8> = (0..20)
        .map(|index| u8::from_str_radix(&blob[index * 2..][..2], 16).unwrap())
        .collect();
    // Not in order.
    let entries: Vec<u8> = ["b", "a"]
        .iter()
        .flat_map(|name| [b"100644 ", name.as_bytes(), b"\0", &raw_blob].concat())
        .collect();
    let options = ["hash-object", "-t", "tree", "-w", "--stdin", "--literally"];
    let unordered = repo.run_with_stdin(&options, &entries);
    // And the same parent twice.
    let odd = raw_commit(&repo, unordered.trim(), &[&root, &root], 1, b"\nodd\n");
    repo.run(&["update-ref", "refs/heads/odd", &odd]);
    let tip = repo.commit_file("secret", "hunter2", "leak");

    let mut filter = remove(&["secret"]);
    filter.remove_larger_than = Some(1000);
    let rewrite = Rewrite::FilterHistory { filter };
    let options = RewriteOptions::default();
    let plan = planned(&repo, &rewrite, &options).await;
    let refs: Vec<_> = plan
        .refs
        .iter()
        .map(|reference| &reference.name[..])
        .collect();
    assert_eq!((plan.commits, refs), (1, vec!["refs/heads/main"]));
    assert_eq!(plan.refs[0].old, tip);
}

#[tokio::test]
async fn text_to_replace_is_found_in_utf_16_files() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let text = |text: &str| -> Vec<u8> { text.encode_utf16().flat_map(u16::to_le_bytes).collect() };
    repo.write("other.reg", text("\u{feff}nothing"));
    repo.commit_file("password.reg", text("\u{feff}hunter2"), "one");
    repo.commit_file("a", "hunter2", "two");
    let rewrite = Rewrite::FilterHistory {
        filter: replace("hunter2"),
    };
    let plan = planned(&repo, &rewrite, &RewriteOptions::default()).await;
    assert_eq!(plan.skipped_paths, [path("password.reg")]);
}

#[tokio::test]
async fn tags_of_files_are_announced_because_they_are_not_filtered() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "one");
    repo.commit_file("secret", "hunter2", "two");
    repo.run(&["tag", "file", "main:secret"]);
    repo.run(&["tag", "-a", "-m", "all", "directory", "main^{tree}"]);
    let options = RewriteOptions::default();
    let rewrite = Rewrite::FilterHistory {
        filter: remove(&["secret"]),
    };
    let plan = planned(&repo, &rewrite, &options).await;
    assert_eq!(
        plan.retained_refs,
        ["refs/tags/directory", "refs/tags/file"]
    );
    let plan = planned(&repo, &reword("main", "new"), &options).await;
    assert!(plan.retained_refs.is_empty());
}

#[tokio::test]
async fn a_merge_that_loses_its_first_parent_is_compared_with_the_other() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let root = repo.commit_file("a", "1", "root");
    let side = repo.commit_file("b", "1", "side");
    // Merged without its changes.
    let merge = raw_commit(&repo, &tree(&repo, &root), &[&root, &side], 1, b"\nmerge\n");
    repo.run(&["reset", "--quiet", "--hard", &merge]);
    let options = RewriteOptions {
        emptied: Some(EmptiedCommits::Drop),
        ..RewriteOptions::default()
    };
    let rewrite = Rewrite::DropCommit { commit: rev(&root) };
    let outcome = rewrite_with(&repo, &rewrite, &options).await;
    assert_eq!(outcome.commits.len(), 3);
    assert!(files(&repo, "main").is_empty());
    assert_eq!(files(&repo, "main~1"), ["b"]);
}

/// Git would replace them, and a restore point does not contain them.
#[tokio::test]
async fn ignored_files_are_not_overwritten() {
    for (new, local) in [
        (".env", ".env"),
        ("local/file", "local"),
        ("local", "local/file"),
    ] {
        let sandbox = Sandbox::new();
        let repo = sandbox.repo("repo");
        repo.commit_file(new, "old", "one");
        repo.run(&["rm", "--quiet", "--", new]);
        let ignoring = repo.commit_file(".gitignore", ".env\nlocal\n", "ignore it instead");
        repo.write(local, "the only copy");
        let rewrite = Rewrite::DropCommit {
            commit: rev(&ignoring),
        };
        let reason = refused(&repo, &rewrite, &RewriteOptions::default()).await;
        assert!(
            matches!(&reason, RewriteRefusal::DirtyWorktree { detail, .. } if detail.contains(local)),
            "{reason:?}"
        );
        // Others are not concerned.
        fs::remove_file(repo.path().join(local)).unwrap();
        let _ = fs::remove_dir(repo.path().join("local"));
        repo.write("dir/.env", "the only copy");
        rewritten(&repo, &rewrite).await;
        assert_eq!(repo.read(new), b"old");
        assert_eq!(repo.read("dir/.env"), b"the only copy");
    }
}

#[tokio::test]
async fn branches_of_other_worktrees_are_not_deleted() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("secret", "1", "leak");
    // Only the first one can be deleted.
    repo.run(&["branch", "gone"]);
    repo.run(&["branch", "used"]);
    repo.commit_file("a", "1", "tip");
    let rewrite = Rewrite::FilterHistory {
        filter: remove(&["secret"]),
    };
    let plan = planned(&repo, &rewrite, &RewriteOptions::default()).await;
    assert_eq!(plan.refs.iter().filter(|r| r.new.is_none()).count(), 2);
    repo.run(&["worktree", "add", "--quiet", "../linked", "used"]);
    assert_eq!(
        refused(&repo, &rewrite, &RewriteOptions::default()).await,
        RewriteRefusal::NothingLeft {
            name: "refs/heads/used".to_owned()
        }
    );
}

/// Git says that it moves them with the other refs, but does not.
#[tokio::test]
async fn detached_worktrees_are_rewritten_with_reftable() {
    let sandbox = Sandbox::new();
    // Since git 2.45.
    let help = sandbox.at(sandbox.path()).try_run(&["init", "-h"]);
    if ![help.stdout, help.stderr].concat().contains("--ref-format") {
        return;
    }
    let repo = sandbox.init("repo", &["--ref-format=reftable"]);
    repo.commit_file("secret", "1", "leak");
    let old = repo.commit_file("a", "1", "tip");
    for name in ["../one", "../two"] {
        repo.run(&["worktree", "add", "--quiet", "--detach", name]);
    }
    let two = sandbox.at(sandbox.path().join("two"));
    let lock = two.run(&[
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "index.lock",
    ]);
    fs::write(lock.trim_end(), "").unwrap();

    // Everything goes back if the last one cannot follow.
    let options = RewriteOptions::default();
    let rewrite = Rewrite::FilterHistory {
        filter: remove(&["secret"]),
    };
    let plan = planned(&repo, &rewrite, &options).await;
    let git = repo.git().await;
    let error = execute(&git, &rewrite, &options, &plan).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::LockHeld);
    let all = ["one", "two", "repo"].map(|name| sandbox.at(sandbox.path().join(name)));
    for worktree in &all {
        assert_eq!(worktree.rev("HEAD"), old);
        assert!(worktree.exists("secret"));
    }

    fs::remove_file(lock.trim_end()).unwrap();
    filtered(&repo, remove(&["secret"])).await;
    for worktree in &all {
        assert_eq!(worktree.rev("HEAD"), repo.rev("main"));
        assert!(!worktree.exists("secret"));
        assert_eq!(status(worktree), "");
    }
}

#[cfg(unix)]
#[tokio::test]
async fn a_hook_that_refuses_changes_nothing() {
    use std::os::unix::fs::PermissionsExt;
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("secret", "1", "leak");
    repo.commit_file("a", "1", "tip");
    repo.run(&["branch", "other"]);
    let before = repo.run(&["for-each-ref"]);
    let options = RewriteOptions::default();
    let rewrite = Rewrite::FilterHistory {
        filter: remove(&["secret"]),
    };
    let plan = planned(&repo, &rewrite, &options).await;
    let hook = repo.path().join(".git/hooks/reference-transaction");
    fs::create_dir_all(hook.parent().unwrap()).unwrap();
    fs::write(&hook, "#!/bin/sh\ntest \"$1\" != prepared\n").unwrap();
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    let git = repo.git().await;
    let result = execute(&git, &rewrite, &options, &plan).await;
    assert!(result.is_err(), "{result:?}");
    assert_eq!(repo.run(&["for-each-ref"]), before);
    assert!(repo.exists("secret"));
    assert_eq!(status(&repo), "");
}

#[tokio::test]
async fn refs_with_hostile_names() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("secret", "1", "leak");
    let tip = repo.commit_file("a", "1", "tip");
    let names = [
        "refs/heads/-d",
        "refs/heads/--stdin",
        "refs/heads/HEAD",
        // Windows has no file with this character.
        #[cfg(not(windows))]
        "refs/heads/$(touch>owned)",
        "refs/heads/a'b;c&d",
        "refs/tags/main",
        "refs/tags/refs/heads/main",
        "refs/heads/refs/tags/main",
    ];
    for name in names {
        repo.run(&["update-ref", name, &tip]);
    }
    repo.run(&["update-ref", &format!("refs/heads/{tip}"), "main~1"]);
    filtered(&repo, remove(&["a"])).await;
    let new = repo.rev("refs/heads/main");
    assert_eq!(files(&repo, "refs/heads/main"), ["secret"]);
    for name in names {
        assert_eq!(repo.rev(name), new, "{name}");
    }
}

/// Files that are not there are only a problem if they must be read.
#[tokio::test]
async fn missing_objects_stop_the_rewrite() {
    let sandbox = Sandbox::new();
    let origin = sandbox.repo("origin");
    origin.commit_file("a", "hunter2", "one");
    origin.commit_file("a", "2", "two");
    origin.commit_file("b", "1", "three");
    origin.run(&["config", "uploadpack.allowFilter", "true"]);
    let url = format!("file://{}", origin.path().display());
    let parent = sandbox.at(sandbox.path());
    parent.run(&["clone", "--quiet", "--filter=blob:none", &url, "clone"]);
    let clone = sandbox.at(sandbox.path().join("clone"));
    fs::rename(origin.path(), sandbox.path().join("moved")).unwrap();

    let options = RewriteOptions::default();
    let before = clone.run(&["for-each-ref"]);
    let rewrite = Rewrite::FilterHistory {
        filter: replace("hunter2"),
    };
    let result = git_core::rewrite::plan(&clone.git().await, &rewrite, &options).await;
    assert!(result.is_err(), "{result:?}");
    assert_eq!(clone.run(&["for-each-ref"]), before);
    let rewrite = Rewrite::FilterHistory {
        filter: remove(&["b"]),
    };
    let plan = planned(&clone, &rewrite, &options).await;
    let git = clone.git().await;
    execute(&git, &rewrite, &options, &plan).await.unwrap();
    assert_eq!(files(&clone, "main"), ["a"]);
    assert_eq!(status(&clone), "");
}

/// As when another program keeps a file open on Windows.
#[cfg(unix)]
#[tokio::test]
async fn files_go_back_when_one_of_them_cannot_change() {
    use std::os::unix::fs::PermissionsExt;
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.write("a", "hunter2");
    repo.write("locked/b", "hunter2");
    repo.write("dir/old", "1");
    repo.commit_file("locked/old", "1", "one");
    repo.run(&["rm", "--quiet", "dir/old", "locked/old"]);
    repo.commit_file("z", "hunter2", "remove two files");
    repo.write("local", "1");
    let other = repo.path().join("../other");
    repo.run(&["worktree", "add", "--quiet", "--detach", "../other"]);
    let other = sandbox.at(other);
    let before = repo.run(&["for-each-ref"]);
    let locked = repo.path().join("locked");
    let allow = |mode| fs::set_permissions(&locked, fs::Permissions::from_mode(mode)).unwrap();
    for rewrite in [
        Rewrite::FilterHistory {
            filter: replace("hunter2"),
        },
        Rewrite::DropCommit {
            commit: rev("main"),
        },
    ] {
        let options = RewriteOptions::default();
        let plan = planned(&repo, &rewrite, &options).await;
        allow(0o555);
        let git = repo.git().await;
        let result = execute(&git, &rewrite, &options, &plan).await;
        allow(0o755);
        assert!(result.is_err(), "{result:?}");
        assert_eq!(repo.run(&["for-each-ref"]), before);
        assert_eq!(status(&repo), "?? local\n");
        assert!(!repo.exists("dir"));
        assert_eq!(status(&other), "");
    }
}

#[tokio::test]
async fn text_is_also_replaced_in_merged_tags() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let root = repo.commit_file("a", "1", "root");
    // The merge of a signed tag keeps it, message included.
    let rest = format!(
        "mergetag object {root}\n type commit\n tag v1\n tagger A <a@b> 1 +0000\n \n hunter2\n\nmerge\n"
    );
    let tip = raw_commit(&repo, &tree(&repo, "main"), &[&root], 1, rest.as_bytes());
    repo.run(&["reset", "--quiet", "--hard", &tip]);
    filtered(&repo, replace("hunter2")).await;
    let commit = raw(&repo, "main");
    assert!(!commit.contains("hunter2"), "{commit}");
    assert!(commit.ends_with("\n\nmerge\n"), "{commit}");
}
