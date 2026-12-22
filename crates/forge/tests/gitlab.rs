#![allow(clippy::unwrap_used)]

mod support;

use forge::*;
use serde_json::{Value, json};
use support::*;
use wiremock::matchers::{header, method, path, query_param};
use wiremock::{Mock, MockServer};

const KIND: PlatformKind = PlatformKind::GitLab;

fn user() -> Value {
    json!({ "id": 1, "username": "octo", "name": "Octo" })
}

fn merge_request() -> Value {
    json!({
        "iid": 4, "title": "t", "state": "opened", "web_url": "w",
        "source_branch": "topic", "target_branch": "main", "sha": "h",
        "source_project_id": 1, "target_project_id": 1,
        "labels": ["bug"], "merge_status": "can_be_merged",
        "diff_refs": { "base_sha": "b", "head_sha": "h", "start_sha": "s" },
    })
}

/// The project path is one percent-encoded segment.
const PROJECT: &str = "/projects/group%2Fsub%2Fdemo";

fn nested() -> RepoRef {
    RepoRef::new("group/sub", "demo")
}

#[tokio::test]
async fn validates_the_token_and_reports_missing_scopes() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/user"))
        .and(header("private-token", TOKEN))
        .respond_with(ok(user()))
        .mount(&server)
        .await;
    on(
        &server,
        "GET",
        "/personal_access_tokens/self",
        ok(json!({ "scopes": ["read_api"] })),
    )
    .await;
    let forge = client(&server, KIND);
    let current = forge.current_user().await.unwrap();
    assert_eq!(current.user.login, "octo");
    assert_eq!(current.missing_scopes, ["api"]);
    assert!(!format!("{forge:?}").contains(TOKEN));
}

#[tokio::test]
async fn follows_pages() {
    let server = MockServer::start().await;
    let next = format!(
        "<{}/api/v4/projects?page=2&per_page=30>; rel=\"next\"",
        server.uri()
    );
    Mock::given(method("GET"))
        .and(path("/projects"))
        .and(query_param("membership", "true"))
        .respond_with(ok(json!([])).insert_header("link", next.as_str()))
        .up_to_n_times(1)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/projects"))
        .and(query_param("page", "2"))
        .respond_with(ok(json!([])))
        .mount(&server)
        .await;
    let forge = client(&server, KIND);
    let mut query = RepoQuery::default();
    let first = forge.list_repositories(&query).await.unwrap();
    query.cursor = first.next;
    let second = forge.list_repositories(&query).await.unwrap();
    assert_eq!(second.next, None);
}

#[tokio::test]
async fn maps_errors() {
    check_error_mapping(KIND).await;
}

#[tokio::test]
async fn keeps_the_token_on_the_api_origin() {
    // The private-token header is not one reqwest would strip by itself.
    check_token_stays_home(KIND, "/projects/octo%2Fdemo/releases").await;
}

#[tokio::test]
async fn reports_insufficient_scope_and_rate_limits() {
    let server = MockServer::start().await;
    let body =
        json!({ "error": "insufficient_scope", "error_description": "more", "scope": "api" });
    on(&server, "GET", "/user", status(403, body)).await;
    on(
        &server,
        "GET",
        "/projects/octo%2Fdemo",
        status(429, json!({})).insert_header("ratelimit-reset", "1900000000"),
    )
    .await;
    let forge = client(&server, KIND);
    let error = forge.current_user().await.unwrap_err();
    assert!(
        matches!(error, ForgeError::Forbidden { ref required_scopes, .. } if required_scopes == &["api"])
    );
    let error = forge.get_repository(&repo()).await.unwrap_err();
    assert!(matches!(
        error,
        ForgeError::RateLimited {
            reset_at: Some(1_900_000_000),
            ..
        }
    ));
}

#[tokio::test]
async fn creates_a_draft_merge_request_in_a_nested_group() {
    let server = MockServer::start().await;
    on(&server, "GET", "/users", ok(json!([user()]))).await;
    let route = format!("{PROJECT}/merge_requests");
    on(&server, "POST", &route, status(201, merge_request())).await;
    let new = NewPullRequest {
        title: "t".into(),
        source_branch: "topic".into(),
        target_branch: "main".into(),
        draft: true,
        reviewers: vec!["octo".into()],
        labels: vec!["a".into(), "b".into()],
        ..Default::default()
    };
    let forge = client(&server, KIND);
    let created = forge.create_pull_request(&nested(), &new).await.unwrap();
    assert_eq!(created.pull_request.head_ref, "refs/merge-requests/4/head");
    assert_eq!(created.pull_request.labels[0].name, "bug");
    let body = &bodies(&server, "POST", &route).await[0];
    assert_eq!(body["title"], "Draft: t");
    assert_eq!(body["labels"], "a,b");
    assert_eq!(body["reviewer_ids"], json!([1]));
    assert_eq!(
        forge.pull_request_refspec(4, "mr-4"),
        "refs/merge-requests/4/head:refs/heads/mr-4"
    );
}

#[tokio::test]
async fn requests_changes_without_publishing_drafts() {
    let server = MockServer::start().await;
    let publish = format!("{PROJECT}/merge_requests/4/draft_notes/bulk_publish");
    let discussions = format!("{PROJECT}/merge_requests/4/discussions");
    on(&server, "POST", &publish, status(204, json!(null))).await;
    on(
        &server,
        "GET",
        &format!("{PROJECT}/merge_requests/4"),
        ok(merge_request()),
    )
    .await;
    on(
        &server,
        "POST",
        &discussions,
        status(400, json!({ "message": "bad line" })),
    )
    .await;
    let review = NewReview {
        verdict: ReviewVerdict::RequestChanges,
        body: "no".into(),
        comments: vec![DiffComment {
            body: "here".into(),
            path: "a".into(),
            old_path: None,
            old_line: None,
            new_line: Some(9),
        }],
        commit_sha: None,
    };
    let outcome = client(&server, KIND)
        .submit_review(&nested(), 4, &review)
        .await
        .unwrap();
    assert_eq!(outcome.warnings.len(), 1);
    let body = &bodies(&server, "POST", &publish).await[0];
    assert_eq!(body["ids"], json!([]));
    assert_eq!(body["reviewer_state"], "requested_changes");
    let body = &bodies(&server, "POST", &discussions).await[0];
    assert_eq!(body["position"]["head_sha"], "h");
    assert_eq!(body["position"]["new_line"], 9);
}

#[tokio::test]
async fn treats_a_refused_merge_as_forbidden() {
    let server = MockServer::start().await;
    on(
        &server,
        "PUT",
        "/projects/octo%2Fdemo/merge_requests/4/merge",
        status(401, json!({ "message": "401 Unauthorized" })),
    )
    .await;
    let forge = client(&server, KIND);
    let error = forge
        .merge_pull_request(&repo(), 4, &MergeOptions::default())
        .await
        .unwrap_err();
    assert!(matches!(error, ForgeError::Forbidden { .. }));
    let options = MergeOptions {
        method: MergeMethod::Rebase,
        ..Default::default()
    };
    let error = forge
        .merge_pull_request(&repo(), 4, &options)
        .await
        .unwrap_err();
    assert!(matches!(error, ForgeError::Unsupported { .. }));
}

#[tokio::test]
async fn reads_discussions_without_system_notes() {
    let server = MockServer::start().await;
    on(
        &server,
        "GET",
        "/projects/octo%2Fdemo/merge_requests/4/discussions",
        ok(json!([
            { "id": "sys", "notes": [{ "id": 1, "body": "pushed", "system": true }] },
            { "id": "d1", "notes": [{
                "id": 2, "body": "why", "resolvable": true, "resolved": true,
                "position": { "new_path": "a", "new_line": 3 },
            }] },
        ])),
    )
    .await;
    let threads = client(&server, KIND)
        .pull_request_threads(&repo(), 4)
        .await
        .unwrap()
        .items;
    assert_eq!(threads.len(), 1);
    assert_eq!(
        (threads[0].resolved, threads[0].new_line),
        (Some(true), Some(3))
    );
}

#[tokio::test]
async fn aggregates_statuses_ignoring_allowed_failures() {
    let server = MockServer::start().await;
    on(
        &server,
        "GET",
        "/projects/octo%2Fdemo/repository/commits/abc/statuses",
        ok(json!([
            { "name": "test", "status": "success" },
            { "name": "lint", "status": "failed", "allow_failure": true },
        ])),
    )
    .await;
    let status = client(&server, KIND)
        .commit_status(&repo(), "abc")
        .await
        .unwrap();
    assert_eq!(status.state, Some(CiState::Success));
}
