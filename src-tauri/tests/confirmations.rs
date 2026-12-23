//! What is lost on a server cannot be brought back: those commands wait for `confirmed`.

#![allow(clippy::unwrap_used)]

mod support;

use git_core::testkit::TestRepo;
use serde_json::{Value, json};
use support::page::Page;

/// The refs of a repository, as git has them.
fn refs(repo: &TestRepo) -> String {
    repo.run(&["for-each-ref", "--format=%(refname) %(objectname)"])
}

fn oid(repo: &TestRepo, name: &str) -> String {
    repo.run(&["rev-parse", name]).trim_end().to_owned()
}

/// A repository and its server, which has `main`, a branch `theirs` that is not here, and the tag `v1`.
async fn published(page: &Page) -> (TestRepo, TestRepo, Value) {
    let server = page.app.sandbox.bare("server");
    let (repo, id) = page.repo("work").await;
    let url = server.path().to_str().unwrap();
    repo.run(&["remote", "add", "origin", url]);
    repo.run(&["tag", "v1"]);
    repo.run(&[
        "push",
        "--quiet",
        "origin",
        "main",
        "main:theirs",
        "refs/tags/v1",
    ]);
    (repo, server, json!(id))
}

/// Refused without a yes, and nothing changed on the server.
fn refused(page: &Page, server: &TestRepo, command: &str, args: Value) {
    let before = refs(server);
    let mut declined = args.clone();
    declined["confirmed"] = json!(false);
    for args in [args, declined] {
        let error = page.try_call(command, args).unwrap_err();
        assert_eq!(error["kind"], "confirmationRequired", "{command}");
        assert_eq!(refs(server), before, "{command}");
    }
}

fn confirmed(page: &Page, command: &str, mut args: Value) {
    args["confirmed"] = json!(true);
    assert_eq!(page.call(command, args)["success"], true, "{command}");
}

#[tokio::test(flavor = "multi_thread")]
async fn pushing_over_or_deleting_on_the_server() {
    let page = Page::new().await;
    let (repo, server, id) = published(&page).await;
    let push = |refs: Value| json!({ "repoId": id, "remote": "origin", "refs": refs });

    // What only adds or moves forward asks nothing.
    repo.commit_file("a.txt", "two\n", "second");
    let forward = json!([
        { "source": "refs/heads/main", "destination": "refs/heads/main" },
        { "source": "refs/heads/main", "destination": "refs/heads/new" },
    ]);
    assert_eq!(page.call("remote_push", push(forward))["success"], true);
    assert_eq!(oid(&server, "main"), oid(&repo, "main"));

    let old = oid(&repo, "main");
    repo.run(&["commit", "--quiet", "--amend", "-m", "rewritten"]);
    let forced = push(json!([{
        "source": "refs/heads/main", "destination": "refs/heads/main", "force": { "type": "yes" },
    }]));
    let leased = push(json!([{
        "source": "refs/heads/main", "destination": "refs/heads/main",
        "force": { "type": "withLease", "expected": old },
    }]));
    let deletion = json!({ "source": null, "destination": "refs/heads/theirs" });
    // One ref that loses something is enough: the others are not sent either.
    let mixed = push(json!([
        { "source": "refs/heads/main", "destination": "refs/heads/other" },
        deletion,
    ]));
    for args in [&forced, &leased, &push(json!([deletion])), &mixed] {
        refused(&page, &server, "remote_push", args.clone());
    }

    // A dry run changes nothing, so it needs no yes.
    let before = refs(&server);
    let mut dry = forced.clone();
    dry["options"] = json!({ "dryRun": true });
    assert_eq!(page.call("remote_push", dry)["refs"][0]["status"], "forced");
    assert_eq!(refs(&server), before);

    confirmed(&page, "remote_push", leased);
    assert_eq!(oid(&server, "main"), oid(&repo, "main"));
    repo.run(&["commit", "--quiet", "--amend", "-m", "rewritten again"]);
    confirmed(&page, "remote_push", forced);
    assert_eq!(oid(&server, "main"), oid(&repo, "main"));
    confirmed(&page, "remote_push", push(json!([deletion])));
    assert!(!refs(&server).contains("refs/heads/theirs"));
}

#[tokio::test(flavor = "multi_thread")]
async fn replacing_and_deleting_tags_of_the_server() {
    let page = Page::new().await;
    let (repo, server, id) = published(&page).await;
    let push = |name: &str, force: bool| json!({ "repoId": id, "remote": "origin", "names": [name], "force": force });

    repo.run(&["tag", "v2"]);
    assert_eq!(page.call("tag_push", push("v2", false))["success"], true);

    repo.commit_file("a.txt", "two\n", "second");
    repo.run(&["tag", "--force", "v1"]);
    // Without force, the server keeps its tag.
    let kept = page.call("tag_push", push("v1", false));
    assert_eq!(kept["refs"][0]["status"], "alreadyExists");
    refused(&page, &server, "tag_push", push("v1", true));
    confirmed(&page, "tag_push", push("v1", true));
    assert_eq!(oid(&server, "v1"), oid(&repo, "v1"));

    let delete = json!({ "repoId": id, "remote": "origin", "names": ["v1"] });
    refused(&page, &server, "tag_delete_remote", delete.clone());
    confirmed(&page, "tag_delete_remote", delete);
    assert!(!refs(&server).contains("refs/tags/v1"));
}

#[tokio::test(flavor = "multi_thread")]
async fn mirroring_to_the_server() {
    let page = Page::new().await;
    let (_repo, server, id) = published(&page).await;
    let mirror = json!({ "repoId": id, "remote": "origin" });

    refused(&page, &server, "remote_push_mirror", mirror.clone());
    let before = refs(&server);
    let mut dry = mirror.clone();
    dry["options"] = json!({ "dryRun": true });
    page.call("remote_push_mirror", dry);
    assert_eq!(refs(&server), before);

    confirmed(&page, "remote_push_mirror", mirror);
    assert!(!refs(&server).contains("refs/heads/theirs"));
}
