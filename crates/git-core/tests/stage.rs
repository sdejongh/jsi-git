#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind, RepoPath,
    diff::{DiffContent, DiffHunk, DiffOptions, DiffTarget, FileDiff, LineEnding, LineKind, file},
    stage::{
        HunkSelection, PartialChange, discard_lines, discard_paths, discard_paths_to_head,
        stage_all, stage_lines, stage_paths, unstage_all, unstage_lines, unstage_paths,
    },
    testkit::{Sandbox, TestRepo},
};

fn path(path: &str) -> RepoPath {
    RepoPath::try_from(path).unwrap()
}

fn status(repo: &TestRepo) -> String {
    repo.run(&["-c", "core.quotePath=false", "status", "--porcelain"])
}

async fn read(repo: &TestRepo, target: &DiffTarget, name: &str, options: &DiffOptions) -> FileDiff {
    file(&repo.git().await, target, &path(name), None, options)
        .await
        .unwrap()
        .expect("a difference")
}

fn hunks(diff: &FileDiff) -> &[DiffHunk] {
    match &diff.content {
        DiffContent::Text { hunks } => hunks,
        other => panic!("not text: {other:?}"),
    }
}

/// Selects the changed lines whose text is in `texts`, with their mark: `-old`, `+new`.
fn select(diff: &FileDiff, options: &DiffOptions, texts: &[&str]) -> PartialChange {
    let hunks = hunks(diff).iter().enumerate().map(|(index, hunk)| {
        let lines = hunk.lines.iter().enumerate().filter_map(|(index, line)| {
            let mark = if line.kind == LineKind::Added {
                '+'
            } else {
                '-'
            };
            let is_wanted = line.kind != LineKind::Context
                && texts.contains(&format!("{mark}{}", line.text).as_str());
            is_wanted.then_some(index as u32)
        });
        HunkSelection {
            hunk: index as u32,
            lines: Some(lines.collect()),
        }
    });
    partial(diff, options, hunks.collect())
}

fn partial(diff: &FileDiff, options: &DiffOptions, hunks: Vec<HunkSelection>) -> PartialChange {
    PartialChange {
        path: diff.path.clone(),
        original_path: diff.original_path.clone(),
        options: options.clone(),
        fingerprint: diff.fingerprint.clone(),
        hunks,
    }
}

async fn stage_some(repo: &TestRepo, name: &str, texts: &[&str]) {
    let options = DiffOptions::default();
    let diff = read(repo, &DiffTarget::Unstaged, name, &options).await;
    stage_lines(&repo.git().await, &select(&diff, &options, texts))
        .await
        .unwrap();
}

async fn unstage_some(repo: &TestRepo, name: &str, texts: &[&str]) {
    let options = DiffOptions::default();
    let diff = read(repo, &DiffTarget::Staged, name, &options).await;
    unstage_lines(&repo.git().await, &select(&diff, &options, texts))
        .await
        .unwrap();
}

async fn discard_some(repo: &TestRepo, name: &str, texts: &[&str]) {
    let options = DiffOptions::default();
    let diff = read(repo, &DiffTarget::Unstaged, name, &options).await;
    discard_lines(&repo.git().await, &select(&diff, &options, texts))
        .await
        .unwrap();
}

#[tokio::test]
async fn whole_files_before_the_first_commit() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    let odd = ["a b", "é", "-x", "*"];
    let odd = if cfg!(windows) { &odd[..3] } else { &odd[..] };
    for name in odd {
        repo.write(name, "x");
    }
    repo.write("other", "x");
    let paths: Vec<_> = odd.iter().map(|name| path(name)).collect();
    stage_paths(&git, &paths).await.unwrap();
    assert!(status(&repo).ends_with("?? other\n"));
    unstage_paths(&git, &paths[..1]).await.unwrap();
    assert!(status(&repo).contains("?? \"a b\"\n"));
    stage_all(&git).await.unwrap();
    assert!(!status(&repo).contains("??"));
    unstage_all(&git).await.unwrap();
    assert!(!status(&repo).contains("A "));
}

#[tokio::test]
async fn nothing_selected_changes_nothing() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "one");
    repo.write("a", "2");
    repo.write("new", "x");
    let git = repo.git().await;
    stage_paths(&git, &[]).await.unwrap();
    unstage_paths(&git, &[]).await.unwrap();
    discard_paths(&git, &[]).await.unwrap();
    assert_eq!(status(&repo), " M a\n?? new\n");
}

#[tokio::test]
async fn deletions_are_staged() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "one");
    repo.delete("a");
    stage_paths(&repo.git().await, &[path("a")]).await.unwrap();
    assert_eq!(status(&repo), "D  a\n");
}

#[tokio::test]
async fn discarding_whole_files() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    for name in ["modified", "deleted", "both", "kept"] {
        repo.write(name, "1");
    }
    repo.commit_all("one");
    repo.write("both", "staged");
    repo.write("added", "staged");
    repo.stage_all();
    for name in [
        "both",
        "added",
        "modified",
        "kept",
        "intended",
        "dir/untracked",
    ] {
        repo.write(name, "2");
    }
    repo.run(&["add", "--intent-to-add", "intended"]);
    repo.delete("deleted");
    let git = repo.git().await;
    let paths = [
        "modified",
        "deleted",
        "both",
        "added",
        "intended",
        "dir/untracked",
    ]
    .map(path);
    discard_paths(&git, &paths).await.unwrap();
    assert_eq!(status(&repo), "A  added\nM  both\n M kept\n");
    assert_eq!(repo.read("both"), b"staged");
    assert!(!repo.exists("intended") && !repo.exists("dir/untracked"));

    discard_paths_to_head(&git, &["both", "added"].map(path))
        .await
        .unwrap();
    assert_eq!(status(&repo), " M kept\n");
    assert!(!repo.exists("added"));
}

#[tokio::test]
async fn a_conflicted_file_is_not_discarded_silently() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.conflicting_merge();
    let before = repo.read("file.txt");
    let error = discard_paths(&repo.git().await, &[path("file.txt")])
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::UnmergedFiles);
    assert_eq!(repo.read("file.txt"), before);
}

#[tokio::test]
async fn lines_in_the_middle_of_a_hunk() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a b", "1\n2\n3\n4\n5\n", "one");
    repo.write("a b", "1\nx\ny\nz\n4\n5\n6\n");

    stage_some(&repo, "a b", &["+y", "-3"]).await;
    assert_eq!(repo.staged("a b"), "1\n2\ny\n4\n5\n");
    assert_eq!(repo.read("a b"), b"1\nx\ny\nz\n4\n5\n6\n");

    stage_paths(&repo.git().await, &[path("a b")])
        .await
        .unwrap();
    unstage_some(&repo, "a b", &["+x", "-2", "+6"]).await;
    // A restored line takes the place it has in the difference: before the added ones.
    assert_eq!(repo.staged("a b"), "1\n2\ny\nz\n4\n5\n");

    unstage_all(&repo.git().await).await.unwrap();
    discard_some(&repo, "a b", &["+z", "-3"]).await;
    assert_eq!(repo.read("a b"), b"1\n3\nx\ny\n4\n5\n6\n");
    assert_eq!(repo.staged("a b"), "1\n2\n3\n4\n5\n");
}

#[tokio::test]
async fn whole_hunks() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let body: String = (1..=30).map(|line| format!("{line}\n")).collect();
    repo.commit_file("a", format!("x\n{body}y\n"), "one");
    repo.write("a", format!("new\nX\n{body}Y\n"));
    let options = DiffOptions::default();
    let diff = read(&repo, &DiffTarget::Unstaged, "a", &options).await;
    let second = vec![HunkSelection {
        hunk: 1,
        lines: None,
    }];
    stage_lines(&repo.git().await, &partial(&diff, &options, second))
        .await
        .unwrap();
    assert_eq!(repo.staged("a"), format!("x\n{body}Y\n"));
}

#[tokio::test]
async fn parts_of_new_and_deleted_files() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("old", "1\n2\n3\n", "one");

    repo.write("dir/new", "a\nb\nc\n");
    stage_some(&repo, "dir/new", &["+b"]).await;
    assert_eq!(repo.staged("dir/new"), "b\n");
    stage_some(&repo, "dir/new", &["+a", "+c"]).await;
    unstage_some(&repo, "dir/new", &["+a"]).await;
    assert_eq!(repo.staged("dir/new"), "b\nc\n");
    unstage_some(&repo, "dir/new", &["+b", "+c"]).await;
    assert_eq!(status(&repo), "?? dir/\n");
    discard_some(&repo, "dir/new", &["+a"]).await;
    assert_eq!(repo.read("dir/new"), b"b\nc\n");
    discard_some(&repo, "dir/new", &["+b", "+c"]).await;
    assert!(!repo.exists("dir/new"));

    repo.delete("old");
    stage_some(&repo, "old", &["-2"]).await;
    assert_eq!(repo.staged("old"), "1\n3\n");
    stage_some(&repo, "old", &["-1", "-3"]).await;
    assert_eq!(status(&repo), "D  old\n");
    unstage_some(&repo, "old", &["-3"]).await;
    assert_eq!(repo.staged("old"), "3\n");
    unstage_all(&repo.git().await).await.unwrap();
    discard_some(&repo, "old", &["-1"]).await;
    assert_eq!(repo.read("old"), b"1\n");
    repo.delete("old");
    discard_some(&repo, "old", &["-1", "-2", "-3"]).await;
    assert_eq!(status(&repo), "");
}

#[tokio::test]
async fn intent_to_add() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.write("new", "a\nb\n");
    repo.run(&["add", "--intent-to-add", "new"]);
    stage_some(&repo, "new", &["+b"]).await;
    assert_eq!(repo.staged("new"), "b\n");
}

#[tokio::test]
async fn parts_of_a_staged_rename() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let body = "same\n".repeat(10);
    repo.commit_file("old", &body, "one");
    repo.run(&["mv", "old", "new"]);
    repo.write("new", format!("a\n{body}b\n"));
    repo.stage_all();
    let git = repo.git().await;
    let options = DiffOptions::default();
    let diff = file(
        &git,
        &DiffTarget::Staged,
        &path("new"),
        Some(&path("old")),
        &options,
    )
    .await;
    let diff = diff.unwrap().unwrap();
    unstage_lines(&git, &select(&diff, &options, &["+a"]))
        .await
        .unwrap();
    assert_eq!(repo.staged("new"), format!("{body}b\n"));
    assert_eq!(status(&repo), "RM old -> new\n");
}

#[tokio::test]
async fn a_difference_that_changed_is_refused() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1\n", "one");
    repo.write("a", "2\n");
    let options = DiffOptions::default();
    let diff = read(&repo, &DiffTarget::Unstaged, "a", &options).await;
    let change = select(&diff, &options, &["+2"]);
    repo.write("a", "3\n");
    let git = repo.git().await;
    for result in [
        stage_lines(&git, &change).await,
        discard_lines(&git, &change).await,
    ] {
        assert_eq!(result.unwrap_err().kind, GitErrorKind::StaleDiff);
    }
    assert_eq!(repo.read("a"), b"3\n");

    repo.write("a", "2\n");
    let outside = partial(
        &diff,
        &options,
        vec![HunkSelection {
            hunk: 0,
            lines: Some(vec![99]),
        }],
    );
    assert_eq!(
        stage_lines(&git, &outside).await.unwrap_err().kind,
        GitErrorKind::InvalidInput
    );
    let nothing = partial(&diff, &options, vec![]);
    assert_eq!(
        stage_lines(&git, &nothing).await.unwrap_err().kind,
        GitErrorKind::InvalidInput
    );
}

#[tokio::test]
async fn converted_line_endings() {
    let sandbox = Sandbox::new();
    sandbox.set_global_config("core.autocrlf", "true");
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1\r\n2\r\n3\r\n", "one");
    assert_eq!(repo.staged("a"), "1\n2\n3\n");
    repo.write("a", "1\r\nx\r\ny\r\n3\r\n");
    stage_some(&repo, "a", &["+x"]).await;
    assert_eq!(repo.staged("a"), "1\n2\nx\n3\n");
    unstage_all(&repo.git().await).await.unwrap();
    discard_some(&repo, "a", &["+x"]).await;
    assert_eq!(repo.read("a"), b"1\r\ny\r\n3\r\n");
    repo.write("new", "a\r\nb\r\n");
    stage_some(&repo, "new", &["+b"]).await;
    assert_eq!(repo.staged("new"), "b\n");
}

#[cfg(unix)]
#[tokio::test]
async fn odd_paths_and_bytes() {
    use std::{ffi::OsStr, os::unix::ffi::OsStrExt};
    let sandbox = Sandbox::new();
    sandbox.set_global_config("apply.whitespace", "fix");
    let repo = sandbox.repo("repo");
    for name in [&b"a\n\"b\"\t\\ "[..], b"caf\xe9 *", b":(top)x"] {
        let native = OsStr::from_bytes(name);
        repo.write(native, "1\n");
        repo.commit_all("one");
        repo.write(native, b"\xff trailing \t\n1\nlast\n");
        let options = DiffOptions::default();
        let path = RepoPath::from_git(name);
        let git = repo.git().await;
        let diff = file(&git, &DiffTarget::Unstaged, &path, None, &options)
            .await
            .unwrap()
            .unwrap();
        stage_lines(&git, &select(&diff, &options, &["+\u{fffd} trailing \t"]))
            .await
            .unwrap();
        discard_lines(&git, &{
            let diff = file(&git, &DiffTarget::Unstaged, &path, None, &options)
                .await
                .unwrap()
                .unwrap();
            select(&diff, &options, &["+last"])
        })
        .await
        .unwrap();
        // The index and the worktree now agree, down to the byte.
        assert_eq!(repo.run(&["diff", "--name-only"]), "");
        assert_eq!(repo.read(native), b"\xff trailing \t\n1\n");
        repo.commit_all("next");
    }
}

/// A line and whether it ends with a line break.
type Line = (String, bool);

fn split(content: &str) -> Vec<Line> {
    let lines = content.split_inclusive('\n');
    lines
        .map(|line| (line.trim_end_matches('\n').to_owned(), line.ends_with('\n')))
        .collect()
}

fn join(lines: &[Line]) -> String {
    let last = lines.len().saturating_sub(1);
    let line = |(index, (text, ends)): (usize, &Line)| {
        let end = if *ends || index < last { "\n" } else { "" };
        format!("{text}{end}")
    };
    lines.iter().enumerate().map(line).collect()
}

/// What selecting changes means, without patches: `base` is the state that is modified. A selected
/// `removed` line leaves it and a selected `inserted` line enters it.
fn expected(
    base: &str,
    hunks: &[DiffHunk],
    is_selected: impl Fn(usize, usize) -> bool,
    reverse: bool,
) -> String {
    let base = split(base);
    let mut result = Vec::new();
    let mut position = 0;
    for (hunk_index, hunk) in hunks.iter().enumerate() {
        let (start, count) = if reverse {
            (hunk.new_start, hunk.new_count)
        } else {
            (hunk.old_start, hunk.old_count)
        };
        let start = if count == 0 { start } else { start - 1 } as usize;
        result.extend_from_slice(&base[position..start]);
        position = start;
        let inserted = if reverse {
            LineKind::Deleted
        } else {
            LineKind::Added
        };
        for (line_index, line) in hunk.lines.iter().enumerate() {
            let selected = line.kind != LineKind::Context && is_selected(hunk_index, line_index);
            if line.kind == inserted {
                if selected {
                    let end = if line.ending == LineEnding::CrLf {
                        "\r"
                    } else {
                        ""
                    };
                    result.push((
                        format!("{}{end}", line.text),
                        line.ending != LineEnding::None,
                    ));
                }
            } else {
                if !selected {
                    result.push(base[position].clone());
                }
                position += 1;
            }
        }
    }
    result.extend_from_slice(&base[position..]);
    join(&result)
}

/// Random files, options and selections, compared with the simple model above.
#[tokio::test]
async fn random_selections() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    let mut seed: u64 = 0x2545_f491_4f6c_dd1d;
    let mut random = |limit: u64| {
        // xorshift
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed % limit
    };
    let mut tested = 0;
    for round in 0..150 {
        let content = |random: &mut dyn FnMut(u64) -> u64| -> String {
            let count = 1 + random(12);
            let mut text: String = (0..count)
                .map(|_| {
                    ["a\n", "b\n", "c\n", "\n", "d\r\n", "- e\n", "\\ f\n"][random(7) as usize]
                })
                .collect();
            if random(2) == 0 && text.len() > 1 {
                text.pop();
            }
            text
        };
        let old = content(&mut random);
        let new = content(&mut random);
        if old == new {
            continue;
        }
        repo.write("f", &old);
        repo.stage_all();
        repo.commit("old");
        repo.write("f", &new);
        let options = DiffOptions {
            context_lines: random(4) as u32,
            ..DiffOptions::default()
        };
        let action = round % 3;
        if action == 1 {
            repo.stage_all();
        }
        let target = if action == 1 {
            DiffTarget::Staged
        } else {
            DiffTarget::Unstaged
        };
        let diff = read(&repo, &target, "f", &options).await;
        let selection: Vec<HunkSelection> = hunks(&diff)
            .iter()
            .enumerate()
            .map(|(index, hunk)| {
                let lines = (0..hunk.lines.len() as u32)
                    .filter(|_| random(2) == 0)
                    .collect();
                HunkSelection {
                    hunk: index as u32,
                    lines: Some(lines),
                }
            })
            .collect();
        let is_selected = |hunk: usize, line: usize| {
            selection[hunk]
                .lines
                .as_ref()
                .unwrap()
                .contains(&(line as u32))
        };
        let any = hunks(&diff).iter().enumerate().any(|(index, hunk)| {
            (0..hunk.lines.len())
                .any(|line| hunk.lines[line].kind != LineKind::Context && is_selected(index, line))
        });
        if !any {
            continue;
        }
        let change = partial(&diff, &options, selection.clone());
        let context =
            format!("round {round}, old {old:?}, new {new:?}, {options:?}, {selection:?}");
        let (result, actual, wanted) = match action {
            0 => {
                let result = stage_lines(&git, &change).await;
                (
                    result,
                    repo.staged("f"),
                    expected(&old, hunks(&diff), is_selected, false),
                )
            }
            1 => {
                let result = unstage_lines(&git, &change).await;
                (
                    result,
                    repo.staged("f"),
                    expected(&new, hunks(&diff), is_selected, true),
                )
            }
            _ => {
                let result = discard_lines(&git, &change).await;
                let actual = String::from_utf8(repo.read("f")).unwrap();
                (
                    result,
                    actual,
                    expected(&new, hunks(&diff), is_selected, true),
                )
            }
        };
        assert_eq!(result, Ok(()), "{context}");
        assert_eq!(actual, wanted, "{context}");
        tested += 1;
    }
    assert!(tested > 90, "{tested}");
}
