#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind, RepoPath,
    blame::{BlameOptions, BlameRange, CopyDetection, blame},
    testkit::{Sandbox, USER_EMAIL},
    validate::Revision,
};

fn path(path: &str) -> RepoPath {
    RepoPath::try_from(path).unwrap()
}

const LINES: &str = "first line of the file\nsecond line of the file\nthird line of the file\n";

#[tokio::test]
async fn follows_renames_and_previous_versions() {
    let sandbox = Sandbox::new();
    sandbox.set_global_config("blame.blankBoundary", "true");
    sandbox.set_global_config("blame.date", "relative");
    sandbox.set_global_config("blame.coloring", "highlightRecent");
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    let empty = blame(&git, &path("a"), &BlameOptions::default()).await;
    assert!(empty.is_err());

    let first = repo.commit_file("old é.txt", LINES, "one");
    repo.run(&["mv", "old é.txt", "new name.txt"]);
    let changed = LINES.replace("second line", "2nd line");
    let second = repo.commit_file("new name.txt", &changed, "two");
    repo.write("new name.txt", format!("{changed}not committed\r\n"));
    let git = repo.git().await;

    let found = blame(&git, &path("new name.txt"), &BlameOptions::default())
        .await
        .unwrap();
    let texts: Vec<_> = found
        .hunks
        .iter()
        .flat_map(|hunk| &hunk.lines)
        .map(|line| (line.number, line.text.as_str()))
        .collect();
    assert_eq!(texts.len(), 4);
    assert_eq!(texts[3], (4, "not committed"));
    let commit = |hunk: usize| &found.commits[found.hunks[hunk].commit as usize];
    assert_eq!(found.hunks.len(), 4);
    assert_eq!(commit(0).oid, first);
    assert_eq!(found.hunks[0].path, path("old é.txt"));
    assert!(commit(0).is_boundary);
    assert_eq!(commit(0).author.email, USER_EMAIL);
    assert_eq!(commit(1).oid, second);
    assert_eq!(commit(1).subject, "two");
    let previous = found.hunks[1].previous.as_ref().unwrap();
    assert_eq!(
        (&previous.oid, &previous.path),
        (&first, &path("old é.txt"))
    );
    assert_eq!(found.hunks[2].commit, found.hunks[0].commit);
    assert_eq!(found.hunks[2].path, path("old é.txt"));
    assert!(commit(3).is_uncommitted);

    // Blaming again from the previous version.
    let options = BlameOptions {
        revision: Some(Revision::new(&previous.oid).unwrap()),
        range: Some(BlameRange { start: 2, end: 2 }),
        ..BlameOptions::default()
    };
    let older = blame(&git, &previous.path, &options).await.unwrap();
    assert_eq!(older.hunks[0].lines[0].text, "second line of the file");

    let options = BlameOptions {
        range: Some(BlameRange { start: 90, end: 99 }),
        ..BlameOptions::default()
    };
    let error = blame(&git, &path("new name.txt"), &options)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::InvalidInput);
    let error = blame(&git, &path("nope"), &BlameOptions::default())
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::PathNotFound);
}

#[tokio::test]
async fn ignored_revisions_and_copies() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let first = repo.commit_file("a", LINES, "one");
    let reformat = repo.commit_file("a", LINES.replace("line", "row"), "reformat");
    repo.write(".git-blame-ignore-revs", format!("{reformat}\n"));
    let git = repo.git().await;

    let oids = async |options: BlameOptions| {
        let found = blame(&git, &path("a"), &options).await.unwrap();
        let ignored = found.hunks[0].lines[0].is_ignored;
        (found.commits[0].oid.clone(), ignored)
    };
    assert_eq!(
        oids(BlameOptions::default()).await,
        (reformat.clone(), false)
    );
    let options = BlameOptions {
        use_ignore_file: true,
        ..BlameOptions::default()
    };
    assert_eq!(oids(options).await, (first.clone(), true));
    let options = BlameOptions {
        ignore_revisions: vec![Revision::new("HEAD").unwrap()],
        ..BlameOptions::default()
    };
    assert_eq!(oids(options).await, (first.clone(), true));

    // The files of the user, with a line that was nowhere before the ignored commit.
    repo.commit_file("c", "1\n", "start");
    let added = repo.commit_file("c", "1\n\nnew\n", "add");
    repo.write("ignored", format!("{reformat}\n{added}\n"));
    sandbox.set_global_config("blame.ignoreRevsFile", "ignored");
    assert_eq!(oids(BlameOptions::default()).await, (first.clone(), true));
    let found = blame(&git, &path("c"), &BlameOptions::default())
        .await
        .unwrap();
    let lines = found.hunks.iter().flat_map(|hunk| &hunk.lines);
    let unblamable: Vec<_> = lines.map(|line| line.is_unblamable).collect();
    assert_eq!(unblamable, [false, true, true]);

    // A configured file that is missing makes blame fail, unless disregarded.
    sandbox.set_global_config("blame.ignoreRevsFile", "missing");
    assert!(
        blame(&git, &path("a"), &BlameOptions::default())
            .await
            .is_err()
    );
    let options = BlameOptions {
        no_configured_ignores: true,
        ..BlameOptions::default()
    };
    assert_eq!(oids(options).await.0, reformat);

    sandbox.set_global_config("blame.ignoreRevsFile", "");
    repo.commit_file("b", LINES.replace("line", "row"), "copy");
    let options = BlameOptions {
        detect: Some(CopyDetection::CopiesAnywhere),
        ..BlameOptions::default()
    };
    let found = blame(&git, &path("b"), &options).await.unwrap();
    assert_eq!(found.hunks[0].path, path("a"));
}

#[cfg(unix)]
#[tokio::test]
async fn names_that_git_quotes_and_bytes_that_are_not_utf8() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let name = "line\nbreak \"quoted\".txt";
    repo.commit_file(name, b"caf\xe9\n", "one");
    let bare = sandbox.clone_of(&repo, "bare");
    let git = bare.git().await;
    let found = blame(&git, &path(name), &BlameOptions::default())
        .await
        .unwrap();
    assert_eq!(found.hunks[0].path, path(name));
    assert_eq!(found.hunks[0].lines[0].text, "caf\u{fffd}");
}
