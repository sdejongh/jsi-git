#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind, RepoPath,
    search::{Pathspec, PatternSyntax, SearchQuery, SearchResults, SearchScope, search},
    testkit::Sandbox,
    validate::Revision,
};
use tokio_util::sync::CancellationToken;

fn query(pattern: &str) -> SearchQuery {
    SearchQuery {
        pattern: pattern.to_owned(),
        ..SearchQuery::default()
    }
}

/// Each line as `path:number:column`.
fn lines(results: &SearchResults) -> Vec<String> {
    results
        .files
        .iter()
        .flat_map(|file| {
            file.lines.iter().map(|line| {
                let column = line.column.map_or(String::new(), |c| c.to_string());
                let path = String::from(file.path.clone());
                format!("{path}:{}:{column}", line.number)
            })
        })
        .collect()
}

#[tokio::test]
async fn scopes_syntax_and_context() {
    let sandbox = Sandbox::new();
    for (key, value) in [
        ("grep.patternType", "perl"),
        ("grep.lineNumber", "false"),
        ("grep.fullName", "false"),
        ("grep.column", "false"),
        ("submodule.recurse", "true"),
    ] {
        sandbox.set_global_config(key, value);
    }
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    assert!(search(&git, &query("x")).await.unwrap().files.is_empty());

    repo.write(".gitignore", "ignored\n");
    repo.write(
        "é dir/a b.txt",
        "one\nfoo (1)\nthree\nfour\nfive\nsix\n123 foo\r\n",
    );
    repo.write("code.rs", "fn Foo() {}\n");
    repo.write("binary", b"\0foo");
    repo.commit_all("one");
    repo.write("code.rs", "staged word\n");
    repo.stage_all();
    repo.write("code.rs", "worktree word\n");
    repo.write("new", "word\n");
    repo.write("ignored", "word\n");
    let git = repo.git().await;

    let found = search(&git, &query("foo")).await.unwrap();
    assert_eq!(lines(&found), ["é dir/a b.txt:2:1", "é dir/a b.txt:7:5"]);
    assert_eq!(found.files[0].lines[1].text, "123 foo");
    assert_eq!((found.matches, found.truncated), (2, false));

    let mut context = query("foo (");
    context.context = 1;
    let found = search(&git, &context).await.unwrap();
    assert_eq!(
        lines(&found),
        ["é dir/a b.txt:1:", "é dir/a b.txt:2:1", "é dir/a b.txt:3:"]
    );

    let mut regex = query("^(f|1)[o2]");
    regex.syntax = PatternSyntax::Regex;
    regex.scope = SearchScope::Revision {
        revision: Revision::head(),
    };
    regex.ignore_case = true;
    regex.context = 1;
    let found = search(&git, &regex).await.unwrap();
    // `foo (1)`, `four` and `123 foo`.
    assert_eq!(found.matches, 3);
    assert_eq!(found.files.len(), 1);
    assert_eq!(
        found.files[0].path,
        RepoPath::try_from("é dir/a b.txt").unwrap()
    );

    let mut scoped = query("word");
    let mut in_scope = async |scope| {
        scoped.scope = scope;
        lines(&search(&git, &scoped).await.unwrap())
    };
    assert_eq!(in_scope(SearchScope::Worktree).await, ["code.rs:1:10"]);
    assert_eq!(in_scope(SearchScope::Index).await, ["code.rs:1:8"]);
    assert_eq!(
        in_scope(SearchScope::Untracked { ignored: false }).await,
        ["code.rs:1:10", "new:1:1"]
    );
    assert_eq!(
        in_scope(SearchScope::Untracked { ignored: true }).await,
        ["code.rs:1:10", "ignored:1:1", "new:1:1"]
    );

    let mut specs = query("o");
    specs.pathspecs = vec![Pathspec::new("*.rs").unwrap()];
    specs.scope = SearchScope::Index;
    assert_eq!(lines(&search(&git, &specs).await.unwrap()), ["code.rs:1:9"]);
    specs.pathspecs = vec![Pathspec::new(":(exclude)é dir").unwrap()];
    specs.pattern = "foo".to_owned();
    assert!(search(&git, &specs).await.unwrap().files.is_empty());

    let mut words = query("fou");
    words.whole_words = true;
    assert!(search(&git, &words).await.unwrap().files.is_empty());
}

#[tokio::test]
async fn limits_errors_cancellation_and_bare() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "match\n".repeat(5000), "one");
    repo.commit_file("b", "-x\n", "two");
    let git = repo.git().await;

    let mut limited = query("match");
    limited.max_results = Some(3);
    let found = search(&git, &limited).await.unwrap();
    assert_eq!((found.matches, found.truncated), (3, true));
    assert_eq!(search(&git, &query("-x")).await.unwrap().matches, 1);

    let mut bad = query("(");
    bad.syntax = PatternSyntax::Regex;
    let error = search(&git, &bad).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::InvalidInput, "{error:?}");
    bad.syntax = PatternSyntax::Perl;
    let error = search(&git, &bad).await.unwrap_err();
    assert!(
        matches!(
            error.kind,
            GitErrorKind::InvalidInput | GitErrorKind::Unsupported
        ),
        "{error:?}"
    );
    assert!(search(&git, &query("")).await.is_err());

    let token = CancellationToken::new();
    token.cancel();
    let error = search(&git.with_cancel(token), &query("match"))
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::Cancelled);

    let bare = sandbox.path().join("bare.git");
    repo.run(&["clone", "--quiet", "--bare", ".", bare.to_str().unwrap()]);
    let mut revision = query("match");
    revision.scope = SearchScope::Revision {
        revision: Revision::head(),
    };
    revision.max_results = Some(1);
    let found = search(&sandbox.git(bare).await, &revision).await.unwrap();
    assert_eq!(found.matches, 1);
}

#[cfg(unix)]
#[tokio::test]
async fn odd_names_and_bytes() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let name = "a\nb:1.txt";
    repo.commit_file(name, b"caf\xe9 here\n", "one");
    repo.write("z", "here\n");
    repo.stage_all();
    let mut found = query("here");
    found.context = 2;
    let found = search(&repo.git().await, &found).await.unwrap();
    assert_eq!(found.files[0].path, RepoPath::try_from(name).unwrap());
    assert_eq!(found.files[0].lines[0].text, "caf\u{fffd} here");
    assert_eq!(found.files[1].path, RepoPath::try_from("z").unwrap());
}
