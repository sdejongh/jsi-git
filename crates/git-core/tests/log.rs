#![allow(clippy::unwrap_used)]

use std::{collections::BTreeSet, time::Instant};

use git_core::{
    Git, GitErrorKind, RepoPath,
    graph::GraphLine,
    log::{
        ContentFilter, LogCursor, LogFilter, LogOrder, LogQuery, LogRow, LogScope, RefLabelKind,
        commit, page,
    },
    testkit::{FIRST_DATE, Sandbox, USER_EMAIL},
    validate::Revision,
};

async fn read_all(git: &Git, query: &LogQuery, page_size: usize) -> Vec<LogRow> {
    let mut rows = Vec::new();
    let mut cursor: Option<LogCursor> = None;
    loop {
        let next = page(git, query, cursor, page_size).await.unwrap();
        assert!(next.rows.len() <= page_size);
        rows.extend(next.rows);
        cursor = next.next;
        if cursor.is_none() {
            return rows;
        }
    }
}

async fn subjects(git: &Git, filter: LogFilter) -> Vec<String> {
    let query = LogQuery {
        filter,
        ..LogQuery::default()
    };
    let rows = read_all(git, &query, 2).await;
    rows.into_iter().map(|row| row.commit.subject).collect()
}

/// The lines leaving a row at the bottom must be the ones entering the next at the top.
fn assert_connected(rows: &[LogRow]) {
    let set = |lines: &[&Vec<GraphLine>]| -> BTreeSet<(u32, u32)> {
        lines
            .iter()
            .flat_map(|lines| lines.iter())
            .map(|line| (line.lane, line.color))
            .collect()
    };
    let mut above = BTreeSet::new();
    for row in rows {
        let graph = row.graph.as_ref().unwrap();
        assert_eq!(above, set(&[&graph.passing, &graph.incoming]), "{row:?}");
        assert!(graph.passing.iter().all(|line| line.lane != graph.lane));
        assert_eq!(graph.outgoing.len(), row.commit.parents.len());
        above = set(&[&graph.passing, &graph.outgoing]);
    }
    assert!(above.is_empty());
}

#[tokio::test]
async fn an_empty_repository_has_an_empty_history() {
    let sandbox = Sandbox::new();
    let git = sandbox.repo("repo").git().await;
    for scope in [LogScope::All, LogScope::Head] {
        let query = LogQuery {
            scope,
            ..LogQuery::default()
        };
        let page = page(&git, &query, None, 10).await.unwrap();
        assert!(page.rows.is_empty() && page.next.is_none());
    }
}

#[tokio::test]
async fn commits_and_labels() {
    let sandbox = Sandbox::new();
    sandbox.set_global_config("log.excludeDecoration", "refs/tags/*");
    sandbox.set_global_config("log.showSignature", "true");
    sandbox.set_global_config("log.date", "relative");
    sandbox.set_global_config("log.follow", "true");
    let repo = sandbox.repo("repo");
    let first = repo.commit_file("a", "1", "one");
    repo.run(&["tag", "v1"]);
    repo.run(&["branch", "a,b"]);
    repo.run(&["update-ref", "refs/jsi-git/undo/1", "HEAD"]);
    repo.run(&["update-ref", "refs/remotes/origin/main", "HEAD"]);
    repo.run(&[
        "symbolic-ref",
        "refs/remotes/origin/HEAD",
        "refs/remotes/origin/main",
    ]);
    repo.write("a", "2");
    repo.run(&[
        "-c",
        "user.name=É\tX",
        "commit",
        "--quiet",
        "-a",
        "--date=1700000000 -0330",
        "-m",
        "two\nlines\n\nbody",
    ]);
    let git = repo.git().await;

    let rows = read_all(&git, &LogQuery::default(), 10).await;
    assert_eq!(rows.len(), 2);
    let second = &rows[0].commit;
    assert_eq!(second.parents, std::slice::from_ref(&first));
    assert_eq!(second.subject, "two lines");
    assert_eq!(second.author.name, "É\tX");
    assert_eq!(
        (second.author.time, second.author.utc_offset),
        (1_700_000_000, -210)
    );
    assert_eq!(second.committer.email, USER_EMAIL);
    let labels = |index: usize| -> Vec<_> {
        let refs = &rows[index].commit.refs;
        refs.iter()
            .map(|label| (label.kind, label.name.as_str(), label.is_head))
            .collect()
    };
    assert_eq!(labels(0), [(RefLabelKind::LocalBranch, "main", true)]);
    let mut first_labels = labels(1);
    first_labels.sort_by_key(|label| label.1);
    assert_eq!(
        first_labels,
        [
            (RefLabelKind::LocalBranch, "a,b", false),
            (RefLabelKind::RemoteBranch, "origin/main", false),
            (RefLabelKind::Tag, "v1", false),
        ]
    );

    repo.run(&["switch", "--quiet", "--detach"]);
    let rows = read_all(&git, &LogQuery::default(), 10).await;
    assert!(
        rows[0]
            .commit
            .refs
            .iter()
            .any(|label| label.kind == RefLabelKind::Head && label.is_head)
    );
}

#[tokio::test]
async fn restore_points_and_file_tags_are_not_history() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "one");
    repo.run(&["tag", "file", "HEAD:a"]);
    repo.run(&["tag", "-a", "tag", "-m", "x"]);
    repo.run(&["tag", "-a", "tag-of-tag", "-m", "x", "tag"]);
    repo.commit_file("a", "2", "hidden");
    repo.run(&["update-ref", "refs/jsi-git/undo/1", "HEAD"]);
    repo.run(&["reset", "--quiet", "--hard", "HEAD~1"]);
    assert_eq!(
        subjects(&repo.git().await, LogFilter::default()).await,
        ["one"]
    );
}

#[tokio::test]
async fn scopes() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.diverge();
    let git = repo.git().await;
    let rev = |name: &str| Revision::new(name).unwrap();
    let count = async |scope| {
        read_all(
            &git,
            &LogQuery {
                scope,
                ..LogQuery::default()
            },
            10,
        )
        .await
        .len()
    };
    assert_eq!(count(LogScope::All).await, 3);
    assert_eq!(count(LogScope::Head).await, 2);
    let scope = LogScope::Revisions {
        include: vec![rev("theirs")],
        exclude: vec![rev("main")],
    };
    assert_eq!(count(scope).await, 1);
    let query = LogQuery {
        scope: LogScope::Revisions {
            include: vec![rev("nope")],
            exclude: vec![],
        },
        ..LogQuery::default()
    };
    let error = page(&git, &query, None, 10).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::RevisionNotFound);
}

#[tokio::test]
async fn filters_across_pages() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a b", "needle\n", "first [x]");
    repo.commit_file("other", "1\n", "second");
    repo.commit_file("a b", "needle\nneedle\n", "Third É");
    repo.commit_file("other", "2\n", "fourth");
    repo.commit_file("a b", "nothing\n", "fifth");
    repo.branch("side");
    repo.commit("on side");
    repo.switch("main");
    repo.merge(&["side"]);
    let git = repo.git().await;
    let filter = LogFilter::default;

    let message = |text: &str| LogFilter {
        message: Some(text.to_owned()),
        ..filter()
    };
    assert_eq!(subjects(&git, message("third é")).await, ["Third É"]);
    assert_eq!(subjects(&git, message("[x]")).await, ["first [x]"]);
    assert_eq!(
        subjects(
            &git,
            LogFilter {
                regex: true,
                ..message("^f.*h$")
            }
        )
        .await,
        ["fifth", "fourth"]
    );
    assert!(
        subjects(
            &git,
            LogFilter {
                case_sensitive: true,
                ..message("third")
            }
        )
        .await
        .is_empty()
    );

    let author = LogFilter {
        author: Some("--test user".to_owned()),
        ..filter()
    };
    assert!(subjects(&git, author).await.is_empty());

    let paths = vec![RepoPath::try_from("a b").unwrap()];
    assert_eq!(
        subjects(&git, LogFilter { paths, ..filter() }).await,
        ["fifth", "Third É", "first [x]"]
    );

    // Pages of 2 for 3 results: the second page must neither repeat nor skip any.
    let content = Some(ContentFilter::Occurrences("needle".to_owned()));
    let found = subjects(
        &git,
        LogFilter {
            content,
            ..filter()
        },
    )
    .await;
    assert_eq!(found, ["fifth", "Third É", "first [x]"]);
    let content = Some(ContentFilter::ChangedLines("^noth".to_owned()));
    assert_eq!(
        subjects(
            &git,
            LogFilter {
                content,
                ..filter()
            }
        )
        .await,
        ["fifth"]
    );

    let first = FIRST_DATE as i64 + 60;
    let until = LogFilter {
        until: Some(first + 60),
        ..filter()
    };
    assert_eq!(subjects(&git, until).await, ["second", "first [x]"]);
    let since = LogFilter {
        since: Some(first + 240),
        merges: Some(false),
        ..filter()
    };
    assert_eq!(subjects(&git, since).await, ["on side", "fifth"]);
    assert_eq!(
        subjects(
            &git,
            LogFilter {
                merges: Some(true),
                ..filter()
            }
        )
        .await
        .len(),
        1
    );
    assert_eq!(
        subjects(
            &git,
            LogFilter {
                first_parent: true,
                ..filter()
            }
        )
        .await
        .len(),
        7
    );
}

#[tokio::test]
async fn pages_are_stable_and_the_graph_continues_across_them() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.generate_history(500, 7);
    repo.run(&["branch", "old", "main~20"]);
    let git = repo.git().await;
    for order in [LogOrder::Topological, LogOrder::Date] {
        let query = LogQuery {
            order,
            ..LogQuery::default()
        };
        let whole = read_all(&git, &query, 1000).await;
        assert_eq!(whole.len(), 500);
        assert_connected(&whole);
        assert_eq!(read_all(&git, &query, 33).await, whole);
    }

    // A commit made between two pages does not shift the second one.
    let query = LogQuery::default();
    let whole = read_all(&git, &query, 1000).await;
    let first = page(&git, &query, None, 10).await.unwrap();
    repo.run(&["reset", "--quiet"]);
    repo.commit("new");
    // The cursor survives a round trip through the UI.
    let json = serde_json::to_string(&first.next.unwrap()).unwrap();
    let second = page(&git, &query, serde_json::from_str(&json).unwrap(), 10)
        .await
        .unwrap();
    let ids = |rows: &[LogRow]| {
        rows.iter()
            .map(|row| row.commit.oid.clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(ids(&second.rows), ids(&whole[10..20]));

    let first_parent = LogFilter {
        first_parent: true,
        ..LogFilter::default()
    };
    let query = LogQuery {
        filter: first_parent,
        scope: LogScope::Head,
        ..LogQuery::default()
    };
    let rows = read_all(&git, &query, 100).await;
    assert!(rows.iter().all(|row| row.graph.as_ref().unwrap().lane == 0));
}

#[tokio::test]
async fn fifty_thousand_commits() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.generate_history(50_000, 12);
    let git = repo.git().await;
    let query = LogQuery::default();

    let start = Instant::now();
    let rows = read_all(&git, &query, 50_000).await;
    let all = start.elapsed();
    assert_eq!(rows.len(), 50_000);
    assert_connected(&rows);

    let start = Instant::now();
    let first = page(&git, &query, None, 200).await.unwrap();
    let first_page = start.elapsed();
    let start = Instant::now();
    page(&git, &query, first.next, 200).await.unwrap();
    let second_page = start.elapsed();
    println!("50k commits: all {all:?}, first page {first_page:?}, second page {second_page:?}");
    // Generous, for slow CI machines and debug builds: this only catches quadratic behaviour.
    assert!(all.as_secs() < 20, "{all:?}");
}

#[tokio::test]
async fn detail_of_a_commit() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let message = "Subject\n\nBody of\nthe message.\n\nCo-authored-by: A <a@example.com>\nRefs: #1";
    let oid = repo.commit_file("a", "1", message);
    repo.run(&["tag", "-a", "v1", "-m", "x"]);
    // A file named like the revision does not make it ambiguous.
    repo.write("v1", "x");
    let git = repo.git().await;
    let detail = commit(&git, &Revision::new("v1").unwrap()).await.unwrap();
    assert_eq!(detail.commit.oid, oid);
    assert_eq!(detail.commit.subject, "Subject");
    assert!(
        detail
            .body
            .starts_with("Body of\nthe message.\n\nCo-authored-by")
    );
    let trailers: Vec<_> = detail
        .trailers
        .iter()
        .map(|t| (t.key.as_str(), t.value.as_str()))
        .collect();
    assert_eq!(
        trailers,
        [("Co-authored-by", "A <a@example.com>"), ("Refs", "#1")]
    );

    let error = commit(&git, &Revision::new("nope").unwrap())
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::RevisionNotFound);
}
