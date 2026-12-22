#![allow(clippy::unwrap_used)]

use git_core::{
    Git, GitErrorKind, RepoPath,
    commit::{CommitOptions, commit},
    conflict::{
        ConflictContent, ConflictDetail, ConflictRegion, ConflictSide, ConflictStyle,
        ConflictedFile, MergeToolName, RegionChoice, TextEncoding, forget_resolutions, list,
        mark_resolved, mark_unresolved, merge_tools, read, read_version, rerere_status,
        resolve_regions, resolve_with_side, resolve_with_text, restore_conflict, run_merge_tool,
        set_rerere_enabled,
    },
    outcome::ContinueOptions,
    pick::{CherryPickOptions, PickSource, cherry_pick, continue_pick},
    rebase::{RebaseOptions, RebaseTarget, rebase},
    status::ConflictKind,
    testkit::{Sandbox, TestRepo},
    validate::Revision,
};

fn path(path: &str) -> RepoPath {
    RepoPath::try_from(path).unwrap()
}

/// Merges `theirs`, which must conflict.
fn merge(repo: &TestRepo) {
    let merge = repo.try_run(&["merge", "theirs"]);
    assert_eq!(merge.code, 1, "expected a conflict: {merge:?}");
}

/// Two versions of one file, over a common one, in conflict.
fn conflict(repo: &TestRepo, name: &str, base: &[u8], ours: &[u8], theirs: &[u8]) {
    repo.commit_file(name, base, "base");
    repo.branch("theirs");
    repo.commit_file(name, theirs, "theirs");
    repo.switch("main");
    repo.commit_file(name, ours, "ours");
    merge(repo);
}

struct Text {
    ours: Option<String>,
    theirs: Option<String>,
    base: Option<String>,
    regions: Vec<ConflictRegion>,
    encoding: TextEncoding,
}

fn text(detail: &ConflictDetail) -> Text {
    match &detail.content {
        ConflictContent::Text {
            base,
            ours,
            theirs,
            regions,
            encoding,
            ..
        } => Text {
            ours: ours.clone(),
            theirs: theirs.clone(),
            base: base.clone(),
            regions: regions.clone(),
            encoding: *encoding,
        },
        other => panic!("not text: {other:?}"),
    }
}

fn conflicts(regions: &[ConflictRegion]) -> Vec<(&str, Option<&str>, &str)> {
    regions
        .iter()
        .filter_map(|region| match region {
            ConflictRegion::Conflict {
                ours, base, theirs, ..
            } => Some((ours.as_str(), base.as_deref(), theirs.as_str())),
            ConflictRegion::Text { .. } => None,
        })
        .collect()
}

async fn choose(git: &Git, name: &str, choices: &[RegionChoice]) -> u32 {
    let detail = read(git, &path(name)).await.unwrap();
    resolve_regions(git, &path(name), &detail.fingerprint, choices)
        .await
        .unwrap()
}

/// `<mode> <content>` in the index.
fn staged(repo: &TestRepo, name: &str) -> (String, String) {
    let entry = repo.run(&["ls-files", "--stage", "--", name]);
    let entry = entry.lines().next().unwrap_or_default().to_owned();
    assert!(entry.contains(" 0\t"), "still in conflict: {entry}");
    (entry[..6].to_owned(), repo.staged(name))
}

/// Every kind of conflict in one merge.
fn all_kinds(repo: &TestRepo) {
    let odd = odd_name();
    for name in [
        "both",
        "deleted by us",
        "deleted by them",
        "old name",
        "link-ish",
    ] {
        repo.write(name, format!("{name}\n1\n2\n3\n"));
    }
    repo.write("binary", b"0\0base");
    repo.commit_all("base");
    repo.branch("theirs");
    repo.write("both", "theirs\n");
    repo.write("deleted by us", "theirs\n");
    repo.delete("deleted by them");
    repo.run(&["mv", "old name", "their name"]);
    repo.write(odd, "theirs\n");
    repo.write("binary", b"0\0theirs");
    repo.commit_all("theirs");
    repo.switch("main");
    repo.write("both", "ours\n");
    repo.delete("deleted by us");
    repo.write("deleted by them", "ours\n");
    repo.run(&["mv", "old name", "our name"]);
    repo.write(odd, "ours\n");
    repo.write("binary", b"0\0ours");
    repo.commit_all("ours");
    merge(repo);
}

fn odd_name() -> &'static str {
    if cfg!(windows) { "é -x" } else { "é\n\t*\"x" }
}

fn find<'a>(files: &'a [ConflictedFile], name: &str) -> &'a ConflictedFile {
    files.iter().find(|file| file.path == path(name)).unwrap()
}

#[tokio::test]
async fn every_kind_is_listed_and_resolved_by_side() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    assert!(list(&repo.git().await).await.unwrap().is_empty());
    all_kinds(&repo);
    let git = repo.git().await;
    let files = list(&git).await.unwrap();
    for (name, kind, cause) in [
        ("both", ConflictKind::BothModified, "contents"),
        (odd_name(), ConflictKind::BothAdded, "contents"),
        ("binary", ConflictKind::BothModified, "binary"),
        ("deleted by us", ConflictKind::DeletedByUs, "modify/delete"),
        (
            "deleted by them",
            ConflictKind::DeletedByThem,
            "modify/delete",
        ),
        ("old name", ConflictKind::BothDeleted, "rename/rename"),
        ("our name", ConflictKind::AddedByUs, "rename/rename"),
        ("their name", ConflictKind::AddedByThem, "rename/rename"),
    ] {
        let file = find(&files, name);
        assert_eq!(file.kind, kind, "{name}");
        assert_eq!(file.cause.as_deref(), Some(cause), "{name}");
    }
    assert_eq!(files.len(), 8);
    assert_eq!(
        find(&files, "our name").related,
        [path("old name"), path("their name")]
    );
    assert!(find(&files, "deleted by us").ours.is_none());

    let binary = read(&git, &path("binary")).await.unwrap();
    assert_eq!(binary.content, ConflictContent::Binary);
    let theirs = read_version(&git, &path("binary"), ConflictSide::Theirs).await;
    assert_eq!(theirs.unwrap().unwrap(), b"0\0theirs");
    let missing = read_version(&git, &path("deleted by us"), ConflictSide::Ours).await;
    assert_eq!(missing.unwrap(), None);

    let all: Vec<RepoPath> = files.iter().map(|file| file.path.clone()).collect();
    let error = resolve_with_side(&git, &[path("link-ish")], ConflictSide::Ours)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::InvalidInput);
    resolve_with_side(&git, &all, ConflictSide::Theirs)
        .await
        .unwrap();
    assert!(list(&git).await.unwrap().is_empty());
    // Exactly the content of the other side.
    assert_eq!(repo.run(&["diff", "--cached", "--name-only", "theirs"]), "");
    assert_eq!(
        repo.run(&["status", "--porcelain", "-unormal"])
            .matches("??")
            .count(),
        0
    );
    assert_eq!(repo.run(&["diff", "--name-only"]), "");
    assert!(!repo.exists("our name") && repo.exists("their name"));

    // And back, then with our side.
    mark_unresolved(&git, &all).await.unwrap();
    let without_detail = |files: &[ConflictedFile]| -> Vec<_> {
        files
            .iter()
            .map(|f| (f.path.clone(), f.kind, f.ours.clone()))
            .collect()
    };
    let again = list(&git).await.unwrap();
    assert_eq!(without_detail(&again), without_detail(&files));
    resolve_with_side(&git, &all, ConflictSide::Ours)
        .await
        .unwrap();
    assert_eq!(repo.run(&["diff", "--cached", "--name-only", "HEAD"]), "");
    assert_eq!(repo.run(&["diff", "--name-only"]), "");

    restore_conflict(&git, &all, Some(ConflictStyle::Diff3))
        .await
        .unwrap();
    assert_eq!(
        without_detail(&list(&git).await.unwrap()),
        without_detail(&files)
    );
    let both = String::from_utf8(repo.read("both")).unwrap();
    assert!(both.contains("|||||||"), "{both}");
    assert_eq!(repo.read("deleted by us"), b"theirs\n");
    assert_eq!(repo.read("deleted by them"), b"ours\n");
    assert_eq!(repo.read("binary"), b"0\0ours");

    resolve_with_side(&git, &all, ConflictSide::Base)
        .await
        .unwrap();
    assert!(repo.exists("old name") && !repo.exists("our name") && !repo.exists(odd_name()));
    let error = mark_unresolved(&git, &[path("link-ish")])
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::InvalidInput);
}

const BASE: &str = "a\n1\nb\nc\nd\ne\nf\ng\n2\nh\ni\nj\nk\n3";

fn version(one: &str, two: &str, three: &str) -> String {
    BASE.replace('1', one).replace('2', two).replace('3', three)
}

#[tokio::test]
async fn hunk_by_hunk() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let ours = version("ours 1\nmore", "ours 2", "ours 3");
    let theirs = version("theirs 1", "theirs 2", "theirs 3");
    conflict(
        &repo,
        "a b",
        BASE.as_bytes(),
        ours.as_bytes(),
        theirs.as_bytes(),
    );
    let git = repo.git().await;
    let detail = read(&git, &path("a b")).await.unwrap();
    assert_eq!(detail.file.kind, ConflictKind::BothModified);
    let content = text(&detail);
    assert_eq!(content.ours.as_ref(), Some(&ours));
    assert_eq!(content.theirs.as_ref(), Some(&theirs));
    assert_eq!(content.base.as_deref(), Some(BASE));
    // The base is known, though the file does not contain it. The last line has no line break.
    assert_eq!(
        conflicts(&content.regions),
        [
            ("ours 1\nmore\n", Some("1\n"), "theirs 1\n"),
            ("ours 2\n", Some("2\n"), "theirs 2\n"),
            ("ours 3", Some("3\n"), "theirs 3"),
        ]
    );
    let ConflictRegion::Conflict {
        ours_label,
        theirs_label,
        ..
    } = &content.regions[1]
    else {
        panic!("{:?}", content.regions);
    };
    assert_eq!(
        (ours_label.as_str(), theirs_label.as_str()),
        ("HEAD", "theirs")
    );

    // Some now, the others later
    let left = choose(
        &git,
        "a b",
        &[
            RegionChoice::OursThenTheirs,
            RegionChoice::Unresolved,
            RegionChoice::Unresolved,
        ],
    )
    .await;
    assert_eq!(left, 2);
    assert_eq!(list(&git).await.unwrap().len(), 1);
    let error = resolve_regions(&git, &path("a b"), &detail.fingerprint, &[])
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::StaleDiff);
    let detail = read(&git, &path("a b")).await.unwrap();
    let error = resolve_regions(
        &git,
        &path("a b"),
        &detail.fingerprint,
        &[RegionChoice::Ours],
    )
    .await
    .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::InvalidInput);
    let left = choose(
        &git,
        "a b",
        &[
            RegionChoice::Custom {
                text: "mine é\n".to_owned(),
            },
            RegionChoice::Theirs,
        ],
    )
    .await;
    assert_eq!(left, 0);
    let expected = version("ours 1\nmore\ntheirs 1", "mine é", "theirs 3");
    assert_eq!(
        staged(&repo, "a b"),
        ("100644".to_owned(), expected.clone())
    );
    assert_eq!(repo.read("a b"), expected.as_bytes());
    let error = read(&git, &path("a b")).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::InvalidInput);

    for (choice, expected) in [
        (RegionChoice::Base, BASE.to_owned() + "\n"),
        (
            RegionChoice::Neither,
            "a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\n".to_owned(),
        ),
        (
            RegionChoice::TheirsThenOurs,
            version(
                "theirs 1\nours 1\nmore",
                "theirs 2\nours 2",
                "theirs 3\nours 3",
            ),
        ),
    ] {
        restore_conflict(&git, &[path("a b")], None).await.unwrap();
        choose(&git, "a b", &[choice.clone(), choice.clone(), choice]).await;
        assert_eq!(staged(&repo, "a b").1, expected);
    }
}

#[tokio::test]
async fn edited_text() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    conflict(&repo, "f", b"0\n", b"ours\n", b"theirs\n");
    let git = repo.git().await;
    let file = path("f");
    let detail = read(&git, &file).await.unwrap();
    resolve_with_text(&git, &file, &detail.fingerprint, "draft é\n<<<<<<< ", false)
        .await
        .unwrap();
    assert_eq!(repo.read("f"), "draft é\n<<<<<<< ".as_bytes());
    assert_eq!(list(&git).await.unwrap().len(), 1);
    let error = resolve_with_text(&git, &file, &detail.fingerprint, "x", true)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::StaleDiff);
    let detail = read(&git, &file).await.unwrap();
    resolve_with_text(&git, &file, &detail.fingerprint, "", true)
        .await
        .unwrap();
    assert_eq!(staged(&repo, "f").1, "");
}

#[tokio::test]
async fn encodings_and_line_endings() {
    let sandbox = Sandbox::new();
    // CRLF in the repository, and Latin-1
    let repo = sandbox.repo("raw");
    conflict(
        &repo,
        "f",
        b"caf\xe9\r\n0\r\nend\r\n",
        b"caf\xe9\r\nours \xe9\r\nend\r\n",
        b"caf\xe9\r\ntheirs\r\nend\r\n",
    );
    let git = repo.git().await;
    let detail = read(&git, &path("f")).await.unwrap();
    let content = text(&detail);
    assert_eq!(content.encoding, TextEncoding::Latin1);
    assert_eq!(content.ours.as_deref(), Some("café\r\nours é\r\nend\r\n"));
    let resolve = async |text: &str| {
        let detail = read(&git, &path("f")).await.unwrap();
        resolve_with_text(&git, &path("f"), &detail.fingerprint, text, true).await
    };
    let error = resolve("café\n€\nend\n").await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::InvalidInput);
    // An editor gives `\n` back.
    resolve("café\nboth é\nend\n").await.unwrap();
    assert_eq!(repo.read("f"), b"caf\xe9\r\nboth \xe9\r\nend\r\n");
    restore_conflict(&git, &[path("f")], None).await.unwrap();
    choose(&git, "f", &[RegionChoice::OursThenTheirs]).await;
    assert_eq!(repo.read("f"), b"caf\xe9\r\nours \xe9\r\ntheirs\r\nend\r\n");

    // Converted by git: LF and UTF-8 in the repository, CRLF and UTF-16 in the worktree
    let repo = sandbox.repo("converted");
    repo.commit_file(
        ".gitattributes",
        "* text eol=crlf\n*.u16 working-tree-encoding=UTF-16LE\n",
        "attributes",
    );
    let utf16 =
        |text: &str| -> Vec<u8> { text.encode_utf16().flat_map(u16::to_le_bytes).collect() };
    repo.write("f.txt", "0\r\nend\r\n");
    repo.commit_file("f.u16", utf16("0\r\nend\r\n"), "base");
    repo.branch("theirs");
    repo.write("f.txt", "theirs\r\nend\r\n");
    repo.commit_file("f.u16", utf16("theirs\r\nend\r\n"), "theirs");
    repo.switch("main");
    repo.write("f.txt", "ours\r\nend\r\n");
    repo.commit_file("f.u16", utf16("ours é\r\nend\r\n"), "ours");
    merge(&repo);
    let git = repo.git().await;
    let detail = read(&git, &path("f.u16")).await.unwrap();
    let content = text(&detail);
    assert_eq!(content.encoding, TextEncoding::Utf8);
    assert_eq!(
        conflicts(&content.regions),
        [("ours é\n", Some("0\n"), "theirs\n")]
    );
    choose(&git, "f.u16", &[RegionChoice::OursThenTheirs]).await;
    assert_eq!(repo.read("f.u16"), utf16("ours é\r\ntheirs\r\nend\r\n"));
    assert_eq!(repo.staged("f.u16"), "ours é\ntheirs\nend\n");
    choose(&git, "f.txt", &[RegionChoice::Unresolved]).await;
    assert!(repo.read("f.txt").ends_with(b">>>>>>> theirs\r\nend\r\n"));
    choose(&git, "f.txt", &[RegionChoice::Ours]).await;
    assert_eq!(repo.read("f.txt"), b"ours\r\nend\r\n");
    assert_eq!(repo.run(&["diff", "--name-only"]), "");
}

#[tokio::test]
async fn modes_are_merged() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("f", "0\n", "base");
    repo.branch("theirs");
    repo.write("f", "theirs\n");
    repo.run(&["add", "--chmod=+x", "f"]);
    repo.commit("theirs");
    repo.run(&["reset", "-q", "--hard"]);
    repo.switch("main");
    repo.commit_file("f", "ours\n", "ours");
    merge(&repo);
    let git = repo.git().await;
    choose(&git, "f", &[RegionChoice::Ours]).await;
    assert_eq!(
        staged(&repo, "f"),
        ("100755".to_owned(), "ours\n".to_owned())
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let data = std::fs::metadata(repo.path().join("f")).unwrap();
        assert_ne!(data.permissions().mode() & 0o100, 0);
    }
}

#[cfg(unix)]
#[tokio::test]
async fn links_and_submodules_have_no_text() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let link = |target: &str| {
        let _ = std::fs::remove_file(repo.path().join("link"));
        std::os::unix::fs::symlink(target, repo.path().join("link")).unwrap();
    };
    link("base");
    let module = |content: &str| {
        let id = repo.rev(content);
        repo.run(&[
            "update-index",
            "--add",
            "--cacheinfo",
            &format!("160000,{id},sub"),
        ]);
    };
    repo.commit_all("base");
    repo.commit("other");
    module("HEAD~1");
    repo.commit("base sub");
    repo.run(&["add", "link"]);
    let commit = |target: &str, revision: &str| {
        link(target);
        repo.run(&["add", "link"]);
        module(revision);
        repo.commit(target);
    };
    repo.branch("theirs");
    commit("theirs", "HEAD~1");
    repo.run(&["checkout", "-q", "-f", "main"]);
    commit("ours", "HEAD");
    merge(&repo);
    let git = repo.git().await;
    let detail = read(&git, &path("link")).await.unwrap();
    assert_eq!(
        detail.content,
        ConflictContent::Symlink {
            base: Some("base".to_owned()),
            ours: Some("ours".to_owned()),
            theirs: Some("theirs".to_owned()),
        }
    );
    let error = resolve_with_text(&git, &path("link"), &detail.fingerprint, "x", true)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::Unsupported);
    let detail = read(&git, &path("sub")).await.unwrap();
    assert_eq!(detail.content, ConflictContent::Submodule);
    resolve_with_side(&git, &[path("link"), path("sub")], ConflictSide::Theirs)
        .await
        .unwrap();
    let target = std::fs::read_link(repo.path().join("link")).unwrap();
    assert_eq!(target.to_str(), Some("theirs"));
    assert_eq!(repo.run(&["diff", "--cached", "--name-only", "theirs"]), "");
}

#[tokio::test]
async fn files_git_does_not_merge() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file(
        ".gitattributes",
        "locked -merge\nbig conflict-marker-size=12\nasset filter=lfs\n",
        "attributes",
    );
    for name in ["locked", "big", "asset"] {
        repo.write(name, "0\nend\n");
    }
    repo.commit_all("base");
    repo.branch("theirs");
    for name in ["locked", "big", "asset"] {
        repo.write(name, "theirs\nend\n");
    }
    repo.commit_all("theirs");
    repo.switch("main");
    for name in ["locked", "big", "asset"] {
        repo.write(name, "ours\n=======\nend\n");
    }
    repo.commit_all("ours");
    merge(&repo);
    let git = repo.git().await;
    // Ours is there, without any sign of a conflict.
    let detail = read(&git, &path("locked")).await.unwrap();
    assert_eq!(conflicts(&text(&detail).regions).len(), 1);
    choose(&git, "locked", &[RegionChoice::Theirs]).await;
    assert_eq!(repo.staged("locked"), "theirs\nend\n");
    let detail = read(&git, &path("big")).await.unwrap();
    assert_eq!(
        conflicts(&text(&detail).regions),
        [("ours\n=======\n", Some("0\n"), "theirs\n")]
    );
    let detail = read(&git, &path("asset")).await.unwrap();
    assert_eq!(detail.content, ConflictContent::Binary);
}

#[tokio::test]
async fn resolved_elsewhere() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    all_kinds(&repo);
    let git = repo.git().await;
    let both = [path("both"), path("deleted by us")];
    let error = mark_resolved(&git, &both, false).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::UnmergedFiles);
    assert_eq!(list(&git).await.unwrap().len(), 8);
    repo.write("both", "by hand\n");
    repo.delete("deleted by us");
    let detail = read(&git, &path("both")).await.unwrap();
    assert!(conflicts(&text(&detail).regions).is_empty());
    mark_resolved(&git, &both, false).await.unwrap();
    assert_eq!(staged(&repo, "both").1, "by hand\n");
    assert_eq!(repo.run(&["ls-files", "deleted by us"]), "");
    mark_resolved(&git, &[path("old name"), path(odd_name())], true)
        .await
        .unwrap();
    assert_eq!(list(&git).await.unwrap().len(), 4);
}

#[tokio::test]
async fn causes_during_other_operations() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.diverge();
    repo.run(&["mv", "file.txt", "ours.txt"]);
    repo.commit("rename");
    repo.switch("theirs");
    repo.delete("file.txt");
    repo.commit_all("delete");
    let git = repo.git().await;
    let head = repo.rev("HEAD");
    let source = PickSource::Commits {
        revisions: vec![Revision::new("main").unwrap()],
    };
    cherry_pick(&git, &source, &CherryPickOptions::default())
        .await
        .unwrap();
    let files = list(&git).await.unwrap();
    let causes: Vec<_> = files.iter().map(|f| f.cause.clone().unwrap()).collect();
    assert!(causes[0].contains("delete"), "{causes:?}");
    let all: Vec<_> = files.into_iter().map(|f| f.path).collect();
    resolve_with_side(&git, &all, ConflictSide::Theirs)
        .await
        .unwrap();
    continue_pick(&git, &ContinueOptions::default())
        .await
        .unwrap();
    assert!(repo.exists("ours.txt"));

    repo.run(&["reset", "-q", "--hard", &head]);
    let target = RebaseTarget {
        upstream: Some(Revision::new("main~1").unwrap()),
        ..RebaseTarget::default()
    };
    rebase(&git, &target, &RebaseOptions::default())
        .await
        .unwrap();
    let files = list(&git).await.unwrap();
    assert_eq!(files[0].cause.as_deref(), Some("contents"));
}

#[tokio::test]
#[allow(clippy::disallowed_methods)]
async fn external_tools() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    all_kinds(&repo);
    let git = repo.git().await;
    repo.run(&[
        "config",
        "mergetool.mine.cmd",
        "cat \"$REMOTE\" >\"$MERGED\"",
    ]);
    repo.run(&["config", "mergetool.mine.trustExitCode", "true"]);
    repo.run(&["config", "mergetool.closed.cmd", "exit 1"]);
    repo.run(&["config", "mergetool.closed.trustExitCode", "true"]);
    repo.run(&["config", "merge.tool", "mine"]);
    let tools = merge_tools(&git).await.unwrap();
    assert_eq!(tools.configured.as_deref(), Some("mine"));
    let found = |name: &str| tools.tools.iter().find(|tool| tool.name.as_str() == name);
    assert!(found("mine").unwrap().is_installed);
    assert!(found("meld").is_some());

    let tool = |name: &str| MergeToolName::new(name).unwrap();
    let both = path("both");
    assert!(
        !run_merge_tool(&git, &both, Some(&tool("closed")))
            .await
            .unwrap()
    );
    let error = run_merge_tool(&git, &both, Some(&tool("nothing")))
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::Unsupported, "{error:?}");
    repo.run(&["config", "mergetool.meld.path", "/does/not/exist"]);
    let error = run_merge_tool(&git, &both, Some(&tool("meld")))
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::Unsupported, "{error:?}");
    let error = run_merge_tool(&git, &path("deleted by us"), None)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::Unsupported);
    assert!(run_merge_tool(&git, &both, None).await.unwrap());
    assert_eq!(staged(&repo, "both").1, "theirs\n");
    assert!(!repo.exists("both.orig"));
    assert!(MergeToolName::new("a b;c").is_err());
}

#[tokio::test]
async fn remembered_resolutions() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.diverge();
    let git = repo.git().await;
    assert!(!rerere_status(&git).await.unwrap().is_enabled);
    set_rerere_enabled(&git, true, false).await.unwrap();
    merge(&repo);
    let status = rerere_status(&git).await.unwrap();
    assert!(status.is_enabled && !status.auto_update);
    assert_eq!(status.recording, [path("file.txt")]);
    choose(&git, "file.txt", &[RegionChoice::TheirsThenOurs]).await;
    commit(&git, &CommitOptions::default()).await.unwrap();

    repo.run(&["reset", "-q", "--hard", "HEAD~1"]);
    merge(&repo);
    let expected = b"first\nother side\nmain side\nlast\n";
    assert_eq!(repo.read("file.txt"), expected);
    let detail = read(&git, &path("file.txt")).await.unwrap();
    assert!(conflicts(&text(&detail).regions).is_empty());
    forget_resolutions(&git, &[path("file.txt")]).await.unwrap();
    repo.run(&["merge", "--abort"]);
    merge(&repo);
    assert_ne!(repo.read("file.txt"), expected);
}
