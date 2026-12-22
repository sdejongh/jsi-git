#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind, RepoPath,
    diff::{
        DiffContent, DiffHunk, DiffOptions, DiffTarget, FileChange, FileDiff, LineEnding, LineKind,
        TextRange, WhitespaceMode, file, files,
    },
    status::ChangeKind,
    testkit::{Sandbox, TestRepo},
    validate::Revision,
};

fn path(path: &str) -> RepoPath {
    RepoPath::try_from(path).unwrap()
}

fn rev(revision: &str) -> Revision {
    Revision::new(revision).unwrap()
}

async fn read_with(
    repo: &TestRepo,
    target: &DiffTarget,
    name: &str,
    options: &DiffOptions,
) -> FileDiff {
    file(&repo.git().await, target, &path(name), None, options)
        .await
        .unwrap()
        .expect("a difference")
}

async fn read(repo: &TestRepo, target: &DiffTarget, name: &str) -> FileDiff {
    read_with(repo, target, name, &DiffOptions::default()).await
}

async fn list(repo: &TestRepo, target: &DiffTarget) -> Vec<FileChange> {
    files(&repo.git().await, target, &DiffOptions::default())
        .await
        .unwrap()
}

fn hunks(diff: &FileDiff) -> &[DiffHunk] {
    match &diff.content {
        DiffContent::Text { hunks } => hunks,
        other => panic!("not text: {other:?}"),
    }
}

/// Lines of the first hunk, in a compact form.
fn lines(diff: &FileDiff) -> Vec<String> {
    let lines = &hunks(diff)[0].lines;
    let mark = |kind| match kind {
        LineKind::Context => ' ',
        LineKind::Added => '+',
        LineKind::Deleted => '-',
    };
    lines
        .iter()
        .map(|line| format!("{}{}", mark(line.kind), line.text))
        .collect()
}

#[tokio::test]
async fn text_with_line_numbers_and_words() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a b", "1\n2\nlet x = old;\n4\n", "one");
    repo.write("a b", "1\n2\nlet x = new;\nmore\n4\n");
    let diff = read(&repo, &DiffTarget::Unstaged, "a b").await;
    assert_eq!(diff.change, ChangeKind::Modified);
    assert!(diff.can_select_lines);
    assert_eq!(
        lines(&diff),
        [" 1", " 2", "-let x = old;", "+let x = new;", "+more", " 4"]
    );
    let hunk = &hunks(&diff)[0];
    let numbers: Vec<_> = hunk
        .lines
        .iter()
        .map(|line| (line.old_line, line.new_line))
        .collect();
    assert_eq!(
        numbers,
        [
            (Some(1), Some(1)),
            (Some(2), Some(2)),
            (Some(3), None),
            (None, Some(3)),
            (None, Some(4)),
            (Some(4), Some(5))
        ]
    );
    assert_eq!(hunk.lines[2].changed, [TextRange { start: 8, end: 11 }]);
    assert_eq!(hunk.lines[3].changed, [TextRange { start: 8, end: 11 }]);

    let none = file(
        &repo.git().await,
        &DiffTarget::Staged,
        &path("a b"),
        None,
        &DiffOptions::default(),
    )
    .await;
    assert_eq!(none.unwrap(), None);
}

#[tokio::test]
async fn line_endings() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("f", "a\nb\nc", "one");
    repo.write("f", "a\r\nb\nc\n");
    let diff = read(&repo, &DiffTarget::Unstaged, "f").await;
    let endings: Vec<_> = hunks(&diff)[0]
        .lines
        .iter()
        .map(|line| (line.kind, line.text.as_str(), line.ending))
        .collect();
    assert_eq!(
        endings,
        [
            (LineKind::Deleted, "a", LineEnding::Lf),
            (LineKind::Added, "a", LineEnding::CrLf),
            (LineKind::Context, "b", LineEnding::Lf),
            (LineKind::Deleted, "c", LineEnding::None),
            (LineKind::Added, "c", LineEnding::Lf),
        ]
    );
    let options = DiffOptions {
        whitespace: WhitespaceMode::IgnoreAll,
        ..DiffOptions::default()
    };
    let diff = file(
        &repo.git().await,
        &DiffTarget::Unstaged,
        &path("f"),
        None,
        &options,
    )
    .await
    .unwrap();
    assert!(diff.is_none_or(|diff| !diff.can_select_lines));
}

#[tokio::test]
async fn untracked_files() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.write("sub/new file", "a\nb");
    repo.write("-", "dash\n");
    repo.write("empty", "");
    let diff = read(&repo, &DiffTarget::Unstaged, "sub/new file").await;
    assert_eq!(
        (diff.change, diff.can_select_lines),
        (ChangeKind::Added, true)
    );
    assert_eq!(diff.new_mode.as_deref(), Some("100644"));
    assert_eq!(lines(&diff), ["+a", "+b"]);
    assert_eq!(
        lines(&read(&repo, &DiffTarget::Unstaged, "-").await),
        ["+dash"]
    );
    let diff = read(&repo, &DiffTarget::Unstaged, "empty").await;
    assert_eq!(
        (diff.change, diff.content),
        (ChangeKind::Added, DiffContent::Unchanged)
    );

    let git = repo.git().await;
    let options = DiffOptions::default();
    let missing = file(
        &git,
        &DiffTarget::Unstaged,
        &path("missing"),
        None,
        &options,
    )
    .await
    .unwrap();
    assert_eq!(missing, None);
    let nested = sandbox.repo("repo/nested");
    nested.commit("one");
    let error = file(
        &git,
        &DiffTarget::Unstaged,
        &path("nested/"),
        None,
        &options,
    )
    .await
    .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::Unsupported);
}

#[tokio::test]
async fn staged_before_the_first_commit() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.write("a", "x\n");
    repo.stage_all();
    assert_eq!(
        read(&repo, &DiffTarget::Staged, "a").await.change,
        ChangeKind::Added
    );
    assert_eq!(
        list(&repo, &DiffTarget::Staged).await[0].change,
        ChangeKind::Added
    );
}

#[tokio::test]
async fn renames_modes_binary_and_types() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.write("old name", "same\n".repeat(10));
    repo.write("binary", b"\0\x01\x02");
    repo.write("script", "x\n");
    repo.write("link", "x\n");
    repo.commit_all("one");
    repo.run(&["mv", "old name", "new é"]);
    repo.write("new é", format!("{}more\n", "same\n".repeat(10)));
    repo.write("binary", b"\0\x03");
    repo.stage_all();
    repo.run(&["update-index", "--chmod=+x", "script"]);
    let target = repo.run_with_stdin(&["hash-object", "-w", "--stdin"], b"script");
    repo.run(&[
        "update-index",
        "--cacheinfo",
        &format!("120000,{},link", target.trim()),
    ]);

    let changes = list(&repo, &DiffTarget::Staged).await;
    let find = |name: &str| changes.iter().find(|file| file.path == path(name)).unwrap();
    assert_eq!(changes.len(), 4);
    let renamed = find("new é");
    assert_eq!(
        (renamed.change, renamed.original_path.clone()),
        (ChangeKind::Renamed, Some(path("old name")))
    );
    assert_eq!((renamed.additions, renamed.deletions), (Some(1), Some(0)));
    assert_eq!(find("binary").additions, None);
    assert_eq!(find("link").change, ChangeKind::TypeChanged);
    assert_eq!(find("script").new_mode.as_deref(), Some("100755"));

    let git = repo.git().await;
    let options = DiffOptions::default();
    let original = path("old name");
    let diff = file(
        &git,
        &DiffTarget::Staged,
        &path("new é"),
        Some(&original),
        &options,
    )
    .await;
    let diff = diff.unwrap().unwrap();
    assert_eq!(
        (diff.change, diff.original_path.as_ref()),
        (ChangeKind::Renamed, Some(&original))
    );
    assert_eq!(
        read(&repo, &DiffTarget::Staged, "binary").await.content,
        DiffContent::Binary
    );
    let diff = read(&repo, &DiffTarget::Staged, "script").await;
    assert_eq!(diff.content, DiffContent::Unchanged);
    assert_eq!(
        (diff.old_mode.as_deref(), diff.new_mode.as_deref()),
        (Some("100644"), Some("100755"))
    );
    let diff = read(&repo, &DiffTarget::Staged, "link").await;
    assert_eq!(
        (diff.change, diff.can_select_lines),
        (ChangeKind::TypeChanged, false)
    );
    assert_eq!(hunks(&diff).len(), 2);
}

#[tokio::test]
async fn a_file_replaced_by_a_directory() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("x", "file\n", "one");
    repo.delete("x");
    repo.write("x/inside", "other\n");
    repo.stage_all();
    let diff = read(&repo, &DiffTarget::Staged, "x").await;
    assert_eq!(
        (diff.change, lines(&diff)),
        (ChangeKind::Deleted, vec!["-file".to_owned()])
    );
}

#[tokio::test]
async fn commits_and_ranges() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("base", "1\n", "one");
    repo.branch("side");
    repo.commit_file("side", "1\n", "side");
    repo.switch("main");
    repo.commit_file("main", "other\n", "two");
    repo.merge(&["side"]);
    let names = async |target: DiffTarget| -> Vec<String> {
        list(&repo, &target)
            .await
            .iter()
            .map(|file| file.path.display())
            .collect()
    };
    let commit = |revision: &str, parent| DiffTarget::Commit {
        revision: rev(revision),
        parent,
    };
    let range = |since_merge_base| DiffTarget::Revisions {
        from: rev("main~1"),
        to: rev("side"),
        since_merge_base,
    };
    assert_eq!(names(commit("main~2", None)).await, ["base"]);
    assert_eq!(names(commit("main", None)).await, ["side"]);
    assert_eq!(names(commit("main", Some(2))).await, ["main"]);
    assert_eq!(names(range(false)).await, ["main", "side"]);
    assert_eq!(names(range(true)).await, ["side"]);
    assert_eq!(
        lines(&read(&repo, &commit("main~2", None), "base").await),
        ["+1"]
    );

    repo.write("base", "2\n");
    assert_eq!(
        names(DiffTarget::Worktree {
            revision: rev("side")
        })
        .await,
        ["base", "main", "side"][..2]
    );
}

#[tokio::test]
async fn conflicts_are_combined() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.conflicting_merge();
    let changes = list(&repo, &DiffTarget::Unstaged).await;
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].change, ChangeKind::Unmerged);

    let diff = read(&repo, &DiffTarget::Unstaged, "file.txt").await;
    assert_eq!(
        (diff.change, diff.can_select_lines),
        (ChangeKind::Unmerged, false)
    );
    let DiffContent::Combined { hunks } = &diff.content else {
        panic!("{diff:?}")
    };
    use LineKind::{Added, Context};
    let lines: Vec<_> = hunks[0]
        .lines
        .iter()
        .map(|line| (&line.sides[..], line.text.as_str()))
        .collect();
    assert_eq!(
        lines,
        [
            (&[Context, Context][..], "first"),
            (&[Added, Added], "<<<<<<< HEAD"),
            (&[Context, Added], "main side"),
            (&[Added, Added], "======="),
            (&[Added, Context], "other side"),
            (&[Added, Added], ">>>>>>> theirs"),
            (&[Context, Context], "last"),
        ]
    );
}

#[tokio::test]
async fn submodules() {
    let sandbox = Sandbox::new();
    let library = sandbox.repo("library");
    let old = library.commit_file("a", "1", "one");
    let repo = sandbox.repo("repo");
    repo.run(&["submodule", "--quiet", "add", "../library", "lib"]);
    repo.commit("add a submodule");
    let inside = sandbox.at(repo.path().join("lib"));
    let new = inside.commit("two");
    inside.write("a", "2");
    let diff = read(&repo, &DiffTarget::Unstaged, "lib").await;
    let expected = DiffContent::Submodule {
        old_commit: Some(old),
        new_commit: Some(new),
        is_dirty: true,
    };
    assert_eq!(diff.content, expected);
    assert!(!diff.can_select_lines);
    assert!(list(&repo, &DiffTarget::Unstaged).await[0].is_submodule);
}

#[tokio::test]
async fn large_files_are_not_read() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.write("big", "some line\n".repeat(100_000));
    let options = DiffOptions {
        max_bytes: 10_000,
        ..DiffOptions::default()
    };
    let diff = read_with(&repo, &DiffTarget::Unstaged, "big", &options).await;
    assert_eq!(
        (diff.content, diff.can_select_lines),
        (DiffContent::TooLarge, false)
    );
}

#[cfg(unix)]
#[tokio::test]
async fn odd_paths_and_encodings() {
    use std::{ffi::OsStr, os::unix::ffi::OsStrExt};
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let names: [&[u8]; 4] = [b"a\nb \"c\"\t", b"caf\xe9", b":(top)*", b"back\\slash"];
    for name in names {
        repo.write(OsStr::from_bytes(name), "1\n");
    }
    repo.commit_all("one");
    for name in names {
        repo.write(OsStr::from_bytes(name), b"\xff\n");
    }
    let changes = list(&repo, &DiffTarget::Unstaged).await;
    assert_eq!(changes.len(), 4);
    for change in changes {
        assert!(names.contains(&change.path.as_bytes()));
        // As the UI does: through JSON and back.
        let json = serde_json::to_string(&change.path).unwrap();
        let path: RepoPath = serde_json::from_str(&json).unwrap();
        let options = DiffOptions::default();
        let diff = file(
            &repo.git().await,
            &DiffTarget::Unstaged,
            &path,
            None,
            &options,
        )
        .await;
        assert_eq!(lines(&diff.unwrap().unwrap()), ["-1", "+\u{fffd}"]);
    }
}

#[tokio::test]
async fn hostile_user_config() {
    let sandbox = Sandbox::new();
    for (key, value) in [
        ("diff.noprefix", "true"),
        ("diff.mnemonicPrefix", "true"),
        ("diff.external", "false"),
        ("diff.context", "0"),
        ("diff.interHunkContext", "50"),
        ("diff.renames", "false"),
        ("diff.submodule", "log"),
        ("diff.suppressBlankEmpty", "true"),
        ("diff.wordRegex", "."),
        ("diff.relative", "true"),
        ("diff.colorMoved", "zebra"),
        ("color.diff", "always"),
    ] {
        sandbox.set_global_config(key, value);
    }
    let repo = sandbox.repo("repo");
    let body = "\n1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n";
    repo.commit_file("a", format!("x\n{body}y\n"), "one");
    repo.write("a", format!("X\n{body}Y\n"));
    let diff = read(&repo, &DiffTarget::Unstaged, "a").await;
    assert_eq!(hunks(&diff).len(), 2);
    assert_eq!(lines(&diff), ["-x", "+X", " ", " 1", " 2"]);
    repo.run(&["mv", "a", "b"]);
    assert_eq!(
        list(&repo, &DiffTarget::Staged).await[0].change,
        ChangeKind::Renamed
    );
}
