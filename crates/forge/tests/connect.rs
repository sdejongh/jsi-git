#![allow(clippy::unwrap_used)]

use forge::*;
use serde_json::json;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

#[test]
fn derives_the_api_address() {
    let cases = [
        (
            PlatformKind::GitHub,
            "https://github.com",
            "https://api.github.com/",
        ),
        (
            PlatformKind::GitHub,
            "https://acme.ghe.com",
            "https://api.acme.ghe.com/",
        ),
        (
            PlatformKind::GitHub,
            "https://git.corp.example/",
            "https://git.corp.example/api/v3",
        ),
        (
            PlatformKind::GitLab,
            "https://h.example/gitlab/",
            "https://h.example/gitlab/api/v4",
        ),
        (
            PlatformKind::Forgejo,
            "https://codeberg.org",
            "https://codeberg.org/api/v1",
        ),
    ];
    for (kind, web, api) in cases {
        let base = ForgeConfig::new(kind, web).api_base().unwrap();
        assert_eq!(base.as_str(), api, "{web}");
    }
}

#[test]
fn refuses_urls_that_would_expose_the_token() {
    for url in [
        "http://git.example",
        "https://user:pw@git.example",
        "ftp://git.example",
        "nope",
    ] {
        let config = ForgeConfig::new(PlatformKind::Gitea, url);
        let result = connect(&config, Credential::token("t"));
        assert!(
            matches!(result, Err(ForgeError::InvalidConfig { .. })),
            "{url}"
        );
    }
    let mut config = ForgeConfig::new(PlatformKind::Gitea, "http://git.example");
    config.allow_insecure_http = true;
    assert!(connect(&config, Credential::token("t")).is_ok());
}

#[tokio::test]
async fn reports_an_unreachable_server_without_the_url() {
    let config = ForgeConfig::new(PlatformKind::Gitea, "http://127.0.0.1:1");
    let forge = connect(&config, Credential::token("s3cr3t")).unwrap();
    let error = forge.current_user().await.unwrap_err();
    assert!(matches!(error, ForgeError::Network { .. }), "{error:?}");
    assert!(!format!("{error:?}").contains("s3cr3t"));
}

#[tokio::test]
async fn detects_the_platform_without_credentials() {
    let cases = [
        ("/api/forgejo/v1/version", 200, PlatformKind::Forgejo),
        ("/api/v1/version", 200, PlatformKind::Gitea),
        ("/api/v4/version", 401, PlatformKind::GitLab),
    ];
    for (route, code, expected) in cases {
        let server = MockServer::start().await;
        let body = json!({ "version": "1", "message": "401 Unauthorized" });
        Mock::given(method("GET"))
            .and(path(route))
            .respond_with(ResponseTemplate::new(code).set_body_json(body))
            .mount(&server)
            .await;
        let detected = detect_platform(&server.uri(), false).await.unwrap();
        assert_eq!(detected, Some(expected));
        for request in server.received_requests().await.unwrap() {
            assert!(!request.headers.contains_key("authorization"));
            assert!(!request.headers.contains_key("private-token"));
        }
    }
    let server = MockServer::start().await;
    assert_eq!(detect_platform(&server.uri(), false).await.unwrap(), None);
}

/// A server whose certificate no authority signed.
async fn untrusted_server() -> std::net::SocketAddr {
    use std::sync::Arc;
    use tokio_rustls::TlsAcceptor;
    use tokio_rustls::rustls::ServerConfig;
    use tokio_rustls::rustls::pki_types::{PrivateKeyDer, PrivatePkcs8KeyDer};

    let generated = rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()]).unwrap();
    let key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(
        generated.signing_key.serialize_der(),
    ));
    let provider = Arc::new(tokio_rustls::rustls::crypto::aws_lc_rs::default_provider());
    let config = ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(vec![generated.cert.der().clone()], key)
        .unwrap();
    let acceptor = TlsAcceptor::from(Arc::new(config));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let acceptor = acceptor.clone();
            // The client is expected to abort the handshake.
            tokio::spawn(async move { drop(acceptor.accept(stream).await) });
        }
    });
    address
}

#[tokio::test]
async fn reports_an_untrusted_certificate_as_a_tls_error() {
    let address = untrusted_server().await;
    let config = ForgeConfig::new(PlatformKind::Gitea, format!("https://{address}"));
    let forge = connect(&config, Credential::token("s3cr3t")).unwrap();
    let error = forge.current_user().await.unwrap_err();
    assert!(matches!(error, ForgeError::Tls { .. }), "{error:?}");
    assert!(!format!("{error:?}").contains("s3cr3t"));
}
