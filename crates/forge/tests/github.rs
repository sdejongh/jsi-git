#![allow(clippy::unwrap_used)]

mod support;

use forge::*;
use serde_json::{Value, json};
use support::*;
use wiremock::matchers::{header, method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

const KIND: PlatformKind = PlatformKind::GitHub;

fn user(login: &str) -> Value {
    json!({ "id": 1, "login": login, "avatar_url": "a", "html_url": "u" })
}

fn pull(number: u64) -> Value {
    json!({
        "number": number, "title": "Fix", "body": null, "state": "open", "draft": true,
        "user": user("octo"), "html_url": "w",
        "head": { "ref": "topic", "sha": "abc", "repo": { "full_name": "someone/demo" } },
        "base": { "ref": "main", "sha": "def", "repo": { "full_name": "octo/demo" } },
    })
}

#[tokio::test]
async fn validates_the_token_and_reports_missing_scopes() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/user"))
        .and(header("authorization", format!("Bearer {TOKEN}").as_str()))
        .and(header("user-agent", "jsi-git"))
        .respond_with(ok(user("octo")).insert_header("x-oauth-scopes", "gist, read:org"))
        .mount(&server)
        .await;
    let forge = client(&server, KIND);
    let current = forge.current_user().await.unwrap();
    assert_eq!(current.user.login, "octo");
    assert_eq!(current.missing_scopes, ["repo"]);
    assert!(!format!("{forge:?}").contains(TOKEN));
}

#[tokio::test]
async fn follows_pages_with_a_cursor() {
    let server = MockServer::start().await;
    let release = |tag: &str| json!({ "tag_name": tag });
    Mock::given(method("GET"))
        .and(path("/repos/octo/demo/releases"))
        .and(query_param("page", "2"))
        .respond_with(ok(json!([release("v1")])))
        .with_priority(1)
        .mount(&server)
        .await;
    let next = format!(
        "<{}/repositories/9/releases?per_page=30&page=2>; rel=\"next\", <x?page=2>; rel=\"last\"",
        server.uri()
    );
    on(
        &server,
        "GET",
        "/repos/octo/demo/releases",
        ok(json!([release("v2")])).insert_header("link", next.as_str()),
    )
    .await;
    let forge = client(&server, KIND);
    let first = forge.list_releases(&repo(), None).await.unwrap();
    assert_eq!(first.items[0].tag_name, "v2");
    let second = forge
        .list_releases(&repo(), first.next.as_deref())
        .await
        .unwrap();
    assert_eq!(second.items[0].tag_name, "v1");
    assert_eq!(second.next, None);
}

#[tokio::test]
async fn maps_errors() {
    check_error_mapping(KIND).await;
}

#[tokio::test]
async fn keeps_the_token_on_the_api_origin() {
    check_token_stays_home(KIND, "/repos/octo/demo/releases").await;
}

#[tokio::test]
async fn follows_a_same_origin_redirect_for_reads_only() {
    let server = MockServer::start().await;
    let moved = ResponseTemplate::new(301).insert_header("location", "/repositories/1");
    on(&server, "GET", "/repos/octo/demo", moved.clone()).await;
    on(
        &server,
        "GET",
        "/repositories/1",
        ok(json!({
            "id": 1, "name": "renamed", "full_name": "octo/renamed", "owner": user("octo"),
            "html_url": "w", "clone_url": "h", "ssh_url": "s", "private": true,
            "allow_squash_merge": true,
        })),
    )
    .await;
    on(&server, "POST", "/repos/octo/demo/issues", moved).await;
    let forge = client(&server, KIND);
    let found = forge.get_repository(&repo()).await.unwrap();
    assert_eq!(found.repo.name, "renamed");
    assert_eq!(found.visibility, Visibility::Private);
    assert_eq!(found.merge_methods, [MergeMethod::Squash]);
    let error = forge
        .create_issue(&repo(), &NewIssue::default())
        .await
        .unwrap_err();
    assert!(matches!(error, ForgeError::UnexpectedResponse { .. }));
}

#[tokio::test]
async fn reports_rate_limits_and_scopes() {
    let server = MockServer::start().await;
    let limited = status(403, json!({ "message": "API rate limit exceeded" }))
        .insert_header("x-ratelimit-remaining", "0")
        .insert_header("x-ratelimit-reset", "1900000000");
    on(&server, "GET", "/user", limited).await;
    let scoped = status(403, json!({ "message": "Forbidden" }))
        .insert_header("x-oauth-scopes", "gist")
        .insert_header("x-accepted-oauth-scopes", "repo");
    on(&server, "GET", "/repos/octo/demo", scoped).await;
    let forge = client(&server, KIND);
    assert_eq!(
        forge.current_user().await.unwrap_err(),
        ForgeError::RateLimited {
            message: "API rate limit exceeded".into(),
            reset_at: Some(1_900_000_000)
        }
    );
    let error = forge.get_repository(&repo()).await.unwrap_err();
    assert!(
        matches!(error, ForgeError::Forbidden { ref required_scopes, .. } if required_scopes == &["repo"])
    );
}

#[tokio::test]
async fn rejects_path_traversal() {
    let server = MockServer::start().await;
    let error = client(&server, KIND)
        .get_repository(&RepoRef::new("octo", ".."))
        .await
        .unwrap_err();
    assert!(matches!(error, ForgeError::Validation { .. }));
    assert!(server.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn creates_a_pull_request_and_keeps_it_when_a_follow_up_fails() {
    let server = MockServer::start().await;
    on(
        &server,
        "POST",
        "/repos/octo/demo/pulls",
        status(201, pull(5)),
    )
    .await;
    on(
        &server,
        "POST",
        "/repos/octo/demo/pulls/5/requested_reviewers",
        status(
            422,
            json!({ "message": "Reviews may only be requested from collaborators" }),
        ),
    )
    .await;
    on(
        &server,
        "POST",
        "/repos/octo/demo/issues/5/labels",
        ok(json!([{ "name": "bug", "color": "ff0000" }])),
    )
    .await;
    let new = NewPullRequest {
        title: "Fix".into(),
        source_branch: "topic".into(),
        source_repo: Some(RepoRef::new("someone", "demo")),
        target_branch: "main".into(),
        draft: true,
        reviewers: vec!["x".into()],
        labels: vec!["bug".into()],
        ..Default::default()
    };
    let created = client(&server, KIND)
        .create_pull_request(&repo(), &new)
        .await
        .unwrap();
    assert_eq!(created.warnings.len(), 1);
    assert!(created.pull_request.from_fork);
    assert_eq!(created.pull_request.head_ref, "refs/pull/5/head");
    assert_eq!(
        created.pull_request.labels[0].color.as_deref(),
        Some("#ff0000")
    );
    let body = &bodies(&server, "POST", "/repos/octo/demo/pulls").await[0];
    assert_eq!(body["head"], "someone:topic");
    assert_eq!(body["draft"], true);
}

#[tokio::test]
async fn searches_merged_pull_requests() {
    let server = MockServer::start().await;
    on(
        &server,
        "GET",
        "/search/issues",
        ok(json!({ "items": [{
            "number": 3, "title": "t", "state": "closed", "html_url": "w",
            "pull_request": { "merged_at": "2026-01-01T00:00:00Z" },
        }] })),
    )
    .await;
    let filter = PullRequestFilter {
        state: PullRequestStateFilter::Merged,
        labels: vec!["a b".into()],
        ..Default::default()
    };
    let page = client(&server, KIND)
        .list_pull_requests(&repo(), &filter)
        .await
        .unwrap();
    assert_eq!(page.items[0].state, PullRequestState::Merged);
    let request = &server.received_requests().await.unwrap()[0];
    let q = request.url.query_pairs().find(|(k, _)| k == "q").unwrap().1;
    assert_eq!(q, "repo:octo/demo is:pr is:merged label:\"a b\"");
}

#[tokio::test]
async fn groups_threads_and_submits_reviews() {
    let server = MockServer::start().await;
    on(
        &server,
        "GET",
        "/repos/octo/demo/issues/5/comments",
        ok(json!([{ "id": 1, "body": "hello", "created_at": "2026-01-01T00:00:00Z" }])),
    )
    .await;
    on(
        &server,
        "GET",
        "/repos/octo/demo/pulls/5/comments",
        ok(json!([
            { "id": 10, "body": "why?", "path": "a.rs", "line": 4, "side": "RIGHT",
              "created_at": "2026-01-02T00:00:00Z" },
            { "id": 11, "body": "because", "path": "a.rs", "line": 4, "in_reply_to_id": 10 },
        ])),
    )
    .await;
    on(
        &server,
        "POST",
        "/repos/octo/demo/pulls/5/reviews",
        ok(json!({})),
    )
    .await;
    let forge = client(&server, KIND);
    // Without the GraphQL API, nothing says which are resolved.
    let threads = forge.pull_request_threads(&repo(), 5).await.unwrap().items;
    assert_eq!(threads.len(), 2);
    assert_eq!(threads[1].resolved, None);
    assert_eq!(threads[1].id, "10");
    assert_eq!(threads[1].new_line, Some(4));
    assert_eq!(threads[1].comments.len(), 2);

    let review = NewReview {
        verdict: ReviewVerdict::RequestChanges,
        body: "no".into(),
        comments: vec![DiffComment {
            body: "gone".into(),
            path: "a.rs".into(),
            old_path: None,
            old_line: Some(2),
            new_line: None,
        }],
        commit_sha: None,
    };
    forge.submit_review(&repo(), 5, &review).await.unwrap();
    let body = &bodies(&server, "POST", "/repos/octo/demo/pulls/5/reviews").await[0];
    assert_eq!(body["event"], "REQUEST_CHANGES");
    assert_eq!(body["comments"][0]["side"], "LEFT");
}

#[tokio::test]
async fn combines_statuses_and_check_runs() {
    let server = MockServer::start().await;
    on(
        &server,
        "GET",
        "/repos/octo/demo/commits/abc/status",
        ok(json!({ "statuses": [{ "state": "success", "context": "ci/legacy" }] })),
    )
    .await;
    on(
        &server,
        "GET",
        "/repos/octo/demo/commits/abc/check-runs",
        ok(json!({ "check_runs": [{ "name": "test", "status": "completed", "conclusion": "failure" }] })),
    )
    .await;
    let status = client(&server, KIND)
        .commit_status(&repo(), "abc")
        .await
        .unwrap();
    assert_eq!(status.state, Some(CiState::Failure));
    assert_eq!(status.checks.len(), 2);
}

#[tokio::test]
async fn resolves_threads_through_graphql() {
    let server = MockServer::start().await;
    on(
        &server,
        "GET",
        "/repos/octo/demo/issues/5/comments",
        ok(json!([])),
    )
    .await;
    on(
        &server,
        "GET",
        "/repos/octo/demo/pulls/5/comments",
        ok(json!([{ "id": 10, "body": "why?", "path": "a.rs", "line": 4, "side": "RIGHT" }])),
    )
    .await;
    let states = json!({ "data": { "repository": { "pullRequest": { "reviewThreads": {
        "pageInfo": { "hasNextPage": false, "endCursor": null },
        "nodes": [{ "id": "T_1", "isResolved": true,
                    "comments": { "nodes": [{ "databaseId": 10 }] } }],
    } } } } });
    on(&server, "POST", "/graphql", ok(states)).await;
    let forge = client(&server, KIND);
    let threads = forge.pull_request_threads(&repo(), 5).await.unwrap().items;
    assert_eq!(threads[0].resolved, Some(true));
    forge.resolve_thread(&repo(), 5, "10", false).await.unwrap();
    let sent = bodies(&server, "POST", "/graphql").await;
    let last = sent.last().unwrap();
    assert!(
        last["query"]
            .as_str()
            .unwrap()
            .contains("unresolveReviewThread")
    );
    assert_eq!(last["variables"]["id"], "T_1");

    // An error comes with the status 200.
    server.reset().await;
    let refused = json!({ "errors": [{ "type": "FORBIDDEN", "message": format!("no {TOKEN}") }] });
    on(&server, "POST", "/graphql", ok(refused)).await;
    let error = forge
        .resolve_thread(&repo(), 5, "10", true)
        .await
        .unwrap_err();
    assert!(matches!(error, ForgeError::Forbidden { .. }), "{error:?}");
    assert_no_token(&error);
}

#[tokio::test]
async fn says_when_a_listing_was_cut() {
    let server = MockServer::start().await;
    let route = "/repos/octo/demo/labels";
    let next = format!("<{}{route}?page=2>; rel=\"next\"", server.uri());
    let endless = ok(json!([{ "name": "bug" }])).insert_header("link", next.as_str());
    on(&server, "GET", route, endless).await;
    let labels = client(&server, KIND).list_labels(&repo()).await.unwrap();
    assert!(labels.truncated);
    assert_eq!(labels.items.len(), 50);

    server.reset().await;
    on(&server, "GET", route, ok(json!([{ "name": "bug" }]))).await;
    let labels = client(&server, KIND).list_labels(&repo()).await.unwrap();
    assert!(!labels.truncated);
}

#[tokio::test]
async fn lists_organisations() {
    let server = MockServer::start().await;
    on(
        &server,
        "GET",
        "/user/orgs",
        ok(json!([{ "login": "acme" }, { "name": "tea", "username": "tea", "full_name": "Tea" }])),
    )
    .await;
    let owners = client(&server, KIND).list_owners().await.unwrap().items;
    assert_eq!(owners[0].login, "acme");
    assert_eq!(owners[1].login, "tea");
    assert_eq!(owners[1].name.as_deref(), Some("Tea"));
}
