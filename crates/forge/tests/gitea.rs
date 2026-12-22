#![allow(clippy::unwrap_used)]

mod support;

use forge::*;
use serde_json::{Value, json};
use support::*;
use wiremock::matchers::{header, method, path, query_param};
use wiremock::{Mock, MockServer};

const KINDS: [PlatformKind; 2] = [PlatformKind::Gitea, PlatformKind::Forgejo];

fn user() -> Value {
    json!({ "id": 1, "login": "octo", "full_name": "Octo" })
}

#[tokio::test]
async fn validates_the_token() {
    for kind in KINDS {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/user"))
            .and(header("authorization", format!("token {TOKEN}").as_str()))
            .respond_with(ok(user()))
            .mount(&server)
            .await;
        let forge = client(&server, kind);
        let current = forge.current_user().await.unwrap();
        assert_eq!(current.user.name.as_deref(), Some("Octo"));
        assert_eq!(current.scopes, None);
        assert!(!format!("{forge:?}").contains(TOKEN));
    }
}

#[tokio::test]
async fn follows_pages_with_the_limit_parameter() {
    let server = MockServer::start().await;
    let next = format!(
        "<{}/repos/search?limit=1&page=2&q=x>; rel=\"next\"",
        server.uri()
    );
    Mock::given(method("GET"))
        .and(path("/repos/search"))
        .and(query_param("limit", "1"))
        .and(query_param("q", "x"))
        .respond_with(ok(json!({ "ok": true, "data": [] })).insert_header("link", next.as_str()))
        .mount(&server)
        .await;
    let forge = client(&server, PlatformKind::Gitea);
    let mut query = RepoQuery {
        search: Some("x".into()),
        scope: RepoScope::All,
        per_page: Some(1),
        ..Default::default()
    };
    let first = forge.list_repositories(&query).await.unwrap();
    query.cursor = first.next;
    assert_eq!(query.cursor.as_deref(), Some("limit=1&page=2&q=x"));
    forge.list_repositories(&query).await.unwrap();
}

#[tokio::test]
async fn maps_errors() {
    for kind in KINDS {
        check_error_mapping(kind).await;
    }
}

#[tokio::test]
async fn keeps_the_token_on_the_api_origin() {
    for kind in KINDS {
        check_token_stays_home(kind, "/repos/octo/demo/releases").await;
    }
}

#[tokio::test]
async fn reports_required_scopes() {
    let server = MockServer::start().await;
    let body =
        json!({ "message": "token does not have at least one of required scope(s): [read:user]" });
    on(&server, "GET", "/user", status(403, body)).await;
    let error = client(&server, PlatformKind::Forgejo)
        .current_user()
        .await
        .unwrap_err();
    assert!(
        matches!(error, ForgeError::Forbidden { ref required_scopes, .. } if required_scopes == &["read:user"])
    );
}

#[tokio::test]
async fn creates_a_draft_with_labels_by_id() {
    let server = MockServer::start().await;
    on(
        &server,
        "GET",
        "/repos/octo/demo/labels",
        ok(json!([{ "id": 7, "name": "bug" }])),
    )
    .await;
    on(&server, "GET", "/orgs/octo/labels", status(404, json!({}))).await;
    on(
        &server,
        "POST",
        "/repos/octo/demo/pulls",
        status(
            201,
            json!({
                "number": 2, "title": "WIP: t", "state": "open", "html_url": "w",
                "labels": null, "requested_reviewers": null,
                "head": { "ref": "topic", "sha": "a", "repo": { "full_name": "octo/demo" } },
                "base": { "ref": "main", "sha": "b", "repo": { "full_name": "octo/demo" } },
            }),
        ),
    )
    .await;
    let forge = client(&server, PlatformKind::Gitea);
    let mut new = NewPullRequest {
        title: "t".into(),
        source_branch: "topic".into(),
        target_branch: "main".into(),
        draft: true,
        labels: vec!["bug".into()],
        ..Default::default()
    };
    forge.create_pull_request(&repo(), &new).await.unwrap();
    let body = &bodies(&server, "POST", "/repos/octo/demo/pulls").await[0];
    assert_eq!(body["title"], "WIP: t");
    assert_eq!(body["labels"], json!([7]));
    new.labels = vec!["nope".into()];
    let error = forge.create_pull_request(&repo(), &new).await.unwrap_err();
    assert!(matches!(error, ForgeError::Validation { .. }));
}

#[tokio::test]
async fn sends_merge_options_in_each_dialect() {
    for (kind, key) in [(PlatformKind::Gitea, "do"), (PlatformKind::Forgejo, "Do")] {
        let server = MockServer::start().await;
        on(
            &server,
            "POST",
            "/repos/octo/demo/pulls/2/merge",
            ok(json!(null)),
        )
        .await;
        let options = MergeOptions {
            method: MergeMethod::RebaseMerge,
            delete_branch: true,
            ..Default::default()
        };
        client(&server, kind)
            .merge_pull_request(&repo(), 2, &options)
            .await
            .unwrap();
        let body = &bodies(&server, "POST", "/repos/octo/demo/pulls/2/merge").await[0];
        assert_eq!(body[key], "rebase-merge");
        assert_eq!(body["delete_branch_after_merge"], true);
    }
}

#[tokio::test]
async fn builds_threads_from_reviews_and_replies_in_place() {
    let server = MockServer::start().await;
    on(
        &server,
        "GET",
        "/repos/octo/demo/issues/2/comments",
        ok(json!([])),
    )
    .await;
    on(
        &server,
        "GET",
        "/repos/octo/demo/pulls/2/reviews",
        ok(json!([{ "id": 4, "state": "COMMENT", "comments_count": 2 },
                  { "id": 5, "state": "REQUEST_REVIEW" }])),
    )
    .await;
    let comment = |id: u64| {
        json!({ "id": id, "body": "b", "path": "a.rs", "position": 3, "original_position": 0,
                "resolver": null })
    };
    on(
        &server,
        "GET",
        "/repos/octo/demo/pulls/2/reviews/4/comments",
        ok(json!([comment(20), comment(21)])),
    )
    .await;
    on(
        &server,
        "POST",
        "/repos/octo/demo/pulls/2/reviews",
        ok(json!({})),
    )
    .await;
    let forge = client(&server, PlatformKind::Forgejo);
    let threads = forge.pull_request_threads(&repo(), 2).await.unwrap().items;
    assert_eq!(threads.len(), 1);
    assert_eq!(threads[0].comments.len(), 2);
    let reviews = forge.pull_request_reviews(&repo(), 2).await.unwrap();
    assert_eq!(reviews.items.len(), 1);
    forge.reply_to_thread(&repo(), 2, "20", "ok").await.unwrap();
    let body = &bodies(&server, "POST", "/repos/octo/demo/pulls/2/reviews").await[0];
    assert_eq!(body["comments"][0]["new_position"], 3);
}

#[tokio::test]
async fn reads_both_shapes_of_runs_and_jobs() {
    let server = MockServer::start().await;
    on(
        &server,
        "GET",
        "/repos/octo/demo/actions/runs",
        ok(json!({ "total_count": 1, "workflow_runs": [
            { "id": 3, "title": "ci", "status": "waiting", "commit_sha": "abc", "prettyref": "main" }
        ] })),
    )
    .await;
    on(
        &server,
        "GET",
        "/repos/octo/demo/actions/runs/3/jobs",
        ok(json!([{ "id": 8, "name": "test", "status": "success" }])),
    )
    .await;
    let forge = client(&server, PlatformKind::Forgejo);
    let runs = forge
        .list_ci_runs(&repo(), &RunFilter::default())
        .await
        .unwrap();
    assert_eq!(runs.items[0].sha, "abc");
    assert_eq!(runs.items[0].state, CiState::Pending);
    let jobs = forge.list_ci_jobs(&repo(), 3).await.unwrap().items;
    assert_eq!((jobs[0].run_id, jobs[0].state), (3, CiState::Success));
    let error = forge
        .rerun_ci(&repo(), RerunTarget::FailedJobs { run_id: 3 })
        .await
        .unwrap_err();
    assert!(matches!(error, ForgeError::Unsupported { .. }));

    server.reset().await;
    on(
        &server,
        "GET",
        "/repos/octo/demo/actions/runs/3/jobs",
        ok(
            json!({ "jobs": [{ "id": 8, "run_id": 3, "name": "t", "status": "completed",
                              "conclusion": "skipped" }] }),
        ),
    )
    .await;
    let jobs = client(&server, PlatformKind::Gitea)
        .list_ci_jobs(&repo(), 3)
        .await
        .unwrap()
        .items;
    assert_eq!(jobs[0].state, CiState::Skipped);
}
