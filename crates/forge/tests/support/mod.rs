#![allow(dead_code)]

use forge::{Credential, Forge, ForgeConfig, ForgeError, PlatformKind, RepoRef, connect};
use serde_json::{Value, json};
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

pub const TOKEN: &str = "s3cr3t-token-value";

pub fn client(server: &MockServer, kind: PlatformKind) -> Box<dyn Forge> {
    let mut config = ForgeConfig::new(kind, server.uri());
    config.api_url = Some(server.uri());
    connect(&config, Credential::token(TOKEN)).unwrap()
}

pub fn repo() -> RepoRef {
    RepoRef::new("octo", "demo")
}

pub async fn on(server: &MockServer, verb: &str, route: &str, response: ResponseTemplate) {
    Mock::given(method(verb))
        .and(path(route))
        .respond_with(response)
        .mount(server)
        .await;
}

pub fn ok(body: Value) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(body)
}

pub fn status(code: u16, body: Value) -> ResponseTemplate {
    ResponseTemplate::new(code).set_body_json(body)
}

/// JSON bodies of the requests received for `verb route`.
pub async fn bodies(server: &MockServer, verb: &str, route: &str) -> Vec<Value> {
    server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .filter(|r| r.method.as_str() == verb && r.url.path() == route)
        .map(|r| serde_json::from_slice(&r.body).unwrap_or(Value::Null))
        .collect()
}

pub fn assert_no_token(error: &ForgeError) {
    let text = format!(
        "{error} {error:?} {}",
        serde_json::to_string(error).unwrap()
    );
    assert!(!text.contains(TOKEN), "token leaked: {text}");
}

type Expected = fn(&ForgeError) -> bool;

/// Status codes common to every platform, checked on `current_user`.
pub async fn check_error_mapping(kind: PlatformKind) {
    let cases: [(u16, Expected); 8] = [
        (401, |e| matches!(e, ForgeError::Unauthorized { .. })),
        (403, |e| matches!(e, ForgeError::Forbidden { .. })),
        (404, |e| matches!(e, ForgeError::NotFound { .. })),
        (405, |e| matches!(e, ForgeError::Conflict { .. })),
        (409, |e| matches!(e, ForgeError::Conflict { .. })),
        (422, |e| matches!(e, ForgeError::Validation { .. })),
        (429, |e| matches!(e, ForgeError::RateLimited { .. })),
        (500, |e| {
            matches!(
                e,
                ForgeError::UnexpectedResponse {
                    status: Some(500),
                    ..
                }
            )
        }),
    ];
    for (code, expected) in cases {
        let server = MockServer::start().await;
        // The server echoes the token, which must be scrubbed.
        let body = json!({ "message": format!("failure for {TOKEN}") });
        on(&server, "GET", "/user", status(code, body)).await;
        let error = client(&server, kind).current_user().await.unwrap_err();
        assert!(expected(&error), "{code}: {error:?}");
        assert_no_token(&error);
    }

    let server = MockServer::start().await;
    let garbage = ResponseTemplate::new(200).set_body_string("<html>portal</html>");
    on(&server, "GET", "/user", garbage).await;
    let error = client(&server, kind).current_user().await.unwrap_err();
    assert!(
        matches!(error, ForgeError::UnexpectedResponse { .. }),
        "{error:?}"
    );
}

/// Redirects stay on the origin of the API; pagination links only give a cursor.
pub async fn check_token_stays_home(kind: PlatformKind, list_route: &str) {
    let elsewhere = MockServer::start().await;
    let server = MockServer::start().await;
    for code in [301, 302, 307, 308] {
        server.reset().await;
        let location = format!("{}/user", elsewhere.uri());
        let response = ResponseTemplate::new(code).insert_header("location", location.as_str());
        on(&server, "GET", "/user", response).await;
        let error = client(&server, kind).current_user().await.unwrap_err();
        assert!(
            matches!(error, ForgeError::UnexpectedResponse { .. }),
            "{error:?}"
        );
        assert_no_token(&error);
    }

    server.reset().await;
    let next = format!("<{}/stolen?page=2>; rel=\"next\"", elsewhere.uri());
    let first = ok(json!([])).insert_header("link", next.as_str());
    on(&server, "GET", list_route, first).await;
    let forge = client(&server, kind);
    let page = forge.list_releases(&repo(), None).await.unwrap();
    assert_eq!(page.next.as_deref(), Some("page=2"));
    forge
        .list_releases(&repo(), page.next.as_deref())
        .await
        .unwrap();
    let requests = server.received_requests().await.unwrap();
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[1].url.path(), list_route);
    assert_eq!(requests[1].url.query(), Some("page=2"));

    assert!(elsewhere.received_requests().await.unwrap().is_empty());
}
