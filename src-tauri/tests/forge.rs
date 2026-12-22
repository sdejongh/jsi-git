//! Accounts on hosting platforms, against a server that imitates one on this machine.

#![cfg(unix)] // The fake `ssh` is a shell script.
#![allow(clippy::unwrap_used)]

mod support;

use std::{os::unix::fs::PermissionsExt, path::Path};

use jsi_git_app::secrets::SecretStore;
use serde_json::{Value, json};
use support::{Options, page::Page};
use wiremock::{
    Mock, MockServer, ResponseTemplate,
    matchers::{header, method, path},
};

const TOKEN: &str = "s3cret-t0ken";

fn ok(body: Value) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(body)
}

/// Answers only with the token.
async fn on(server: &MockServer, verb: &str, route: &str, answer: ResponseTemplate) {
    Mock::given(method(verb))
        .and(path(format!("/api/v1{route}")))
        .and(header("authorization", format!("token {TOKEN}").as_str()))
        .respond_with(answer)
        .mount(server)
        .await;
}

async fn gitea() -> MockServer {
    // Not from the pool, which would keep it listening after its end.
    let server = MockServer::builder().start().await;
    let user = json!({ "id": 1, "login": "octo", "full_name": "Octo Cat" });
    on(&server, "GET", "/user", ok(user)).await;
    Mock::given(method("GET"))
        .and(path("/api/v1/version"))
        .respond_with(ok(json!({ "version": "1.25.0" })))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .respond_with(
            ResponseTemplate::new(401)
                .set_body_json(json!({ "message": "invalid username, password or token" })),
        )
        .with_priority(10)
        .mount(&server)
        .await;
    server
}

fn add(page: &Page, server: &MockServer, token: &str) -> Result<Value, Value> {
    page.try_call(
        "forge_add_account",
        json!({
            "platform": "gitea",
            "webUrl": format!("{}/", server.uri()),
            "allowInsecureHttp": false,
            "token": token,
            "useForGit": false,
        }),
    )
}

/// Everything the app wrote, except the keyring.
fn written(directory: &Path) -> String {
    let mut text = String::new();
    for entry in std::fs::read_dir(directory).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            text += &written(&path);
        } else {
            text += &String::from_utf8_lossy(&std::fs::read(&path).unwrap());
        }
    }
    text
}

fn assert_secret(page: &Page) {
    assert!(!page.app.everything_sent().contains(TOKEN));
    assert!(!written(&page.app.sandbox.path()).contains(TOKEN));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_token_only_goes_to_the_keyring() {
    let server = gitea().await;
    let page = Page::new().await;
    let detected = page.call(
        "forge_detect",
        json!({ "webUrl": server.uri(), "allowInsecureHttp": false }),
    );
    assert_eq!(detected, "gitea");

    let error = add(&page, &server, "wrong").unwrap_err();
    assert_eq!(error["kind"], "forgeUnauthorized");
    assert!(!error.to_string().contains("wrong\""), "{error}");
    assert_eq!(page.call("forge_accounts", json!({})), json!([]));

    let added = add(&page, &server, TOKEN).unwrap();
    assert_eq!(added["login"], "octo");
    let accounts = page.call("forge_accounts", json!({}));
    assert_eq!(accounts[0]["webUrl"], server.uri());
    assert_eq!(accounts[0]["hasToken"], true);
    assert_eq!(accounts[0]["useForGit"], false);
    assert!(!accounts.to_string().contains(TOKEN));
    // Again: the same account, not a second one.
    assert_eq!(add(&page, &server, TOKEN).unwrap()["id"], added["id"]);
    assert_eq!(
        page.call("forge_accounts", json!({}))
            .as_array()
            .unwrap()
            .len(),
        1
    );

    // Git signs in with it only if the user agrees.
    let host = server.uri().replace("http://", "http://octo@");
    let password = format!("password:{host}");
    assert_eq!(page.app.keyring.get(&password).unwrap(), None);
    let account = added["id"].clone();
    page.call(
        "forge_use_for_git",
        json!({ "accountId": account, "allowed": true }),
    );
    let kept = page.app.keyring.get(&password).unwrap().unwrap();
    assert_eq!(kept.reveal(), TOKEN);
    assert_eq!(page.call("forge_accounts", json!({}))[0]["useForGit"], true);
    assert_secret(&page);

    // Removed from the list of the keyring: the client in memory is not used any more.
    let args = json!({ "accountId": account });
    page.call("forge_check_account", args.clone());
    page.call(
        "credential_forget",
        json!({ "credential": { "kind": "accessToken", "target": host } }),
    );
    let error = page
        .try_call("forge_check_account", args.clone())
        .unwrap_err();
    assert_eq!(error["kind"], "forgeNoToken");
    assert_eq!(page.call("forge_accounts", json!({}))[0]["hasToken"], false);
    let replace = json!({ "accountId": account, "token": TOKEN });
    page.call("forge_replace_token", replace);
    page.call("forge_check_account", args.clone());

    page.call("forge_remove_account", args);
    assert_eq!(page.call("forge_accounts", json!({})), json!([]));
    assert_eq!(page.call("credential_list", json!({})), json!([]));
    assert_eq!(page.app.keyring.get(&password).unwrap(), None);
    assert_secret(&page);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_redirect_does_not_take_the_token_elsewhere() {
    let server = gitea().await;
    let other = MockServer::start().await;
    let page = Page::new().await;
    let account = add(&page, &server, TOKEN).unwrap()["id"].clone();
    let elsewhere = format!("{}/api/v1/repos/octo/demo", other.uri());
    let answer = ResponseTemplate::new(302).insert_header("location", elsewhere.as_str());
    on(&server, "GET", "/repos/octo/demo", answer).await;
    let args = json!({ "accountId": account, "repo": { "owner": "octo", "name": "demo" } });
    let error = page.try_call("forge_repository", args).unwrap_err();
    assert_eq!(error["kind"], "forgeUnexpected");
    assert!(other.received_requests().await.unwrap().is_empty());

    // Neither does another address in the settings.
    let mut settings = page.call("settings_get", json!({}))["forge"]["accounts"].clone();
    settings[0]["webUrl"] = other.uri().into();
    page.call(
        "settings_update",
        json!({ "patch": { "forge": { "accounts": settings } } }),
    );
    let args = json!({ "accountId": account });
    let error = page.try_call("forge_check_account", args).unwrap_err();
    assert_eq!(error["kind"], "forgeNoToken");
    assert!(other.received_requests().await.unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn finds_the_account_of_a_remote() {
    let server = gitea().await;
    let programs = tempfile::tempdir().unwrap();
    let ssh = programs.path().join("ssh");
    std::fs::write(
        &ssh,
        "#!/bin/sh\necho port 22\ncase \"$3\" in work) echo hostname 127.0.0.1;; *) echo \"hostname $3\";; esac\n",
    )
    .unwrap();
    std::fs::set_permissions(&ssh, PermissionsExt::from_mode(0o755)).unwrap();
    let path = std::env::var("PATH").unwrap();
    let page = Page::with(Options {
        git_env: vec![(
            "PATH".into(),
            format!("{}:{path}", programs.path().display()),
        )],
        ..Options::default()
    })
    .await;
    let (repo, id) = page.repo("repo").await;
    for (name, url) in [
        ("alias", "work:octo/demo.git".to_owned()),
        ("folder", "/srv/demo.git".to_owned()),
        ("http", format!("{}/octo/demo.git", server.uri())),
        ("other", "git@github.com:me/thing.git".to_owned()),
        ("unknown", "git@code.lan:octo/demo.git".to_owned()),
    ] {
        repo.run(&["remote", "add", name, &url]);
    }
    let args = json!({ "repoId": id });
    let before = page.call("forge_remotes", args.clone());
    assert_eq!(before[2]["accounts"], json!([]));
    assert_eq!(before[2]["webUrl"], server.uri());

    let account = add(&page, &server, TOKEN).unwrap()["id"].clone();
    let remotes = page.call("forge_remotes", args.clone());
    let demo = json!({ "owner": "octo", "name": "demo" });
    assert_eq!(remotes[0]["repo"], demo);
    assert_eq!(remotes[0]["accounts"], json!([account]));
    assert_eq!(remotes[1]["host"], Value::Null);
    assert_eq!(remotes[2]["repo"], demo);
    assert_eq!(remotes[3]["platform"], "github");
    assert_eq!(remotes[3]["accounts"], json!([]));
    assert_eq!(remotes[4]["accounts"], json!([]));

    // The user tells which account it is.
    let link = json!({ "host": "code.lan", "accountId": account });
    page.call("forge_link_host", link);
    assert_eq!(page.call("forge_remotes", args)[4]["repo"], demo);
}

#[tokio::test(flavor = "multi_thread")]
async fn asks_before_what_everyone_will_see() {
    let server = gitea().await;
    let page = Page::new().await;
    let account = add(&page, &server, TOKEN).unwrap()["id"].clone();
    let repo = json!({ "owner": "octo", "name": "demo" });
    let merge = json!({
        "accountId": account, "repo": repo, "number": 1,
        "options": { "method": "merge", "deleteBranch": false },
    });
    let create = json!({
        "accountId": account,
        "new": { "name": "demo", "visibility": "public", "autoInit": false },
    });
    for (command, mut args) in [
        ("forge_merge_pull", merge),
        ("forge_create_repository", create),
    ] {
        let sent = server.received_requests().await.unwrap().len();
        let error = page.try_call(command, args.clone()).unwrap_err();
        assert_eq!(error["kind"], "confirmationRequired");
        assert_eq!(server.received_requests().await.unwrap().len(), sent);
        args["confirmed"] = true.into();
        // Then the server decides. Here it does not know them.
        let error = page.try_call(command, args).unwrap_err();
        assert_eq!(error["kind"], "forgeNotFound");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn says_why_the_platform_refused() {
    let server = gitea().await;
    let page = Page::new().await;
    let account = add(&page, &server, TOKEN).unwrap()["id"].clone();
    let limited = ResponseTemplate::new(429)
        .insert_header("retry-after", "60")
        .set_body_json(json!({ "message": format!("slow down {TOKEN}") }));
    on(&server, "GET", "/repos/octo/demo/labels", limited).await;
    let args = json!({ "accountId": account, "repo": { "owner": "octo", "name": "demo" } });
    let error = page.try_call("forge_labels", args).unwrap_err();
    assert_eq!(error["kind"], "forgeRateLimited");
    assert!(error["forge"]["resetAt"].as_u64().unwrap() > 0);
    assert!(!error.to_string().contains(TOKEN));

    drop(server);
    let args = json!({ "accountId": account });
    let error = page.try_call("forge_check_account", args).unwrap_err();
    assert_eq!(error["kind"], "forgeNetwork");
}
