#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind,
    sync::PushStatus,
    tag::{
        CreateTagOptions, TagKind, create_tag, delete_remote_tags, delete_tag, push_tags,
        tag_detail,
    },
    testkit::{Sandbox, TestRepo, USER_EMAIL},
    validate::{RemoteName, Revision, TagName},
};

fn name(value: &str) -> TagName {
    TagName::new(value).unwrap()
}

fn annotated(message: &str) -> CreateTagOptions {
    CreateTagOptions {
        kind: TagKind::Annotated {
            message: message.to_owned(),
        },
        ..CreateTagOptions::default()
    }
}

fn repo(sandbox: &Sandbox) -> TestRepo {
    let repo = sandbox.repo("repo");
    repo.commit_file("a b", "1\n", "one");
    repo
}

#[tokio::test]
async fn create_read_and_delete() {
    let sandbox = Sandbox::new();
    sandbox.set_global_config("tag.gpgSign", "true");
    sandbox.set_global_config("tag.forceSignAnnotated", "true");
    sandbox.set_global_config("core.commentChar", "#");
    let repo = repo(&sandbox);
    let git = repo.git().await;

    let light = name("é/light");
    create_tag(&git, &light, &CreateTagOptions::default())
        .await
        .unwrap();
    let detail = tag_detail(&git, &light).await.unwrap();
    assert_eq!(detail.target, repo.rev("HEAD"));
    assert_eq!(detail.target_type, "commit");
    assert_eq!(detail.annotation, None);

    let version = name("v1");
    let message = "Version 1\n\n# not a comment\n- é";
    create_tag(&git, &version, &annotated(message))
        .await
        .unwrap();
    let detail = tag_detail(&git, &version).await.unwrap();
    assert_eq!(detail.oid, repo.rev("v1"));
    assert_eq!(detail.target, repo.rev("HEAD"));
    let annotation = detail.annotation.unwrap();
    assert_eq!(annotation.message, message);
    assert_eq!(annotation.tagger_email, USER_EMAIL);
    assert!(!annotation.is_signed && annotation.time.is_some());

    let again = create_tag(&git, &version, &annotated("x")).await;
    assert_eq!(again.unwrap_err().kind, GitErrorKind::AlreadyExists);
    let replace = CreateTagOptions {
        force: true,
        target: Some(Revision::new("HEAD:a b").unwrap()),
        ..CreateTagOptions::default()
    };
    create_tag(&git, &version, &replace).await.unwrap();
    assert_eq!(
        tag_detail(&git, &version).await.unwrap().target_type,
        "blob"
    );

    let empty = create_tag(&git, &name("x"), &annotated(" \n")).await;
    assert_eq!(empty.unwrap_err().kind, GitErrorKind::InvalidInput);

    // A tag whose name is the start of another is not found instead.
    let missing = tag_detail(&git, &name("é")).await;
    assert_eq!(missing.unwrap_err().kind, GitErrorKind::RevisionNotFound);

    assert_eq!(delete_tag(&git, &light).await.unwrap(), repo.rev("HEAD"));
    let gone = delete_tag(&git, &light).await;
    assert_eq!(gone.unwrap_err().kind, GitErrorKind::RevisionNotFound);
}

#[tokio::test]
async fn empty_repository() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let result = create_tag(&repo.git().await, &name("v"), &CreateTagOptions::default()).await;
    assert_eq!(result.unwrap_err().kind, GitErrorKind::RevisionNotFound);
}

#[cfg(unix)]
#[tokio::test]
async fn signed_with_ssh() {
    use git_core::tag::{TagSignatureStatus, verify_tag};

    let sandbox = Sandbox::new();
    let key = sandbox.path().join("key");
    // Not git: allowed to run directly.
    #[allow(clippy::disallowed_methods)]
    let generated = std::process::Command::new("ssh-keygen")
        .args(["-q", "-t", "ed25519", "-N", "", "-f"])
        .arg(&key)
        .status();
    if !generated.is_ok_and(|status| status.success()) {
        return;
    }
    let public = std::fs::read_to_string(sandbox.path().join("key.pub")).unwrap();
    sandbox.set_global_config("gpg.format", "ssh");
    sandbox.set_global_config("user.signingKey", key.to_str().unwrap());
    let repo = repo(&sandbox);
    let git = repo.git().await;

    let signed = CreateTagOptions {
        kind: TagKind::Signed {
            message: "signed".to_owned(),
            key: None,
        },
        ..CreateTagOptions::default()
    };
    create_tag(&git, &name("s"), &signed).await.unwrap();
    let annotation = tag_detail(&git, &name("s")).await.unwrap().annotation;
    let annotation = annotation.unwrap();
    assert!(annotation.is_signed);
    assert_eq!(annotation.message, "signed");

    let found = verify_tag(&git, &name("s")).await.unwrap();
    assert_eq!(found.status, TagSignatureStatus::CannotCheck, "{found:?}");

    let allowed = sandbox.path().join("allowed");
    std::fs::write(&allowed, "").unwrap();
    sandbox.set_global_config("gpg.ssh.allowedSignersFile", allowed.to_str().unwrap());
    let found = verify_tag(&git, &name("s")).await.unwrap();
    assert_eq!(found.status, TagSignatureStatus::Untrusted, "{found:?}");

    std::fs::write(&allowed, format!("{USER_EMAIL} {public}")).unwrap();
    let found = verify_tag(&git, &name("s")).await.unwrap();
    assert_eq!(found.status, TagSignatureStatus::Good, "{found:?}");
    assert_eq!(found.signer.as_deref(), Some(USER_EMAIL));

    create_tag(&git, &name("plain"), &annotated("x"))
        .await
        .unwrap();
    let found = verify_tag(&git, &name("plain")).await.unwrap();
    assert_eq!(found.status, TagSignatureStatus::Unsigned);
}

#[tokio::test]
async fn publish_and_delete_on_a_remote() {
    let sandbox = Sandbox::new();
    let origin = sandbox.bare("origin.git");
    let repo = repo(&sandbox);
    repo.run(&["remote", "add", "origin", origin.path().to_str().unwrap()]);
    repo.run(&["tag", "v1"]);
    // A branch of the same name must not be confused with the tag.
    repo.run(&["branch", "v1"]);
    repo.run(&["tag", "é/2"]);
    let git = repo.git().await;
    let remote = RemoteName::new("origin").unwrap();
    let names = [name("v1"), name("é/2")];

    let result = push_tags(&git, &remote, &names, false).await.unwrap();
    assert!(result.success);
    assert_eq!(origin.rev("refs/tags/v1"), repo.rev("HEAD"));

    repo.commit_file("c", "2\n", "two");
    repo.run(&["tag", "--force", "v1"]);
    let result = push_tags(&git, &remote, &names[..1], false).await.unwrap();
    assert_eq!(result.refs[0].status, PushStatus::AlreadyExists);
    let result = push_tags(&git, &remote, &names[..1], true).await.unwrap();
    assert_eq!(result.refs[0].status, PushStatus::Forced);

    let result = delete_remote_tags(&git, &remote, &names).await.unwrap();
    assert!(result.success);
    assert_eq!(origin.run(&["tag"]), "");
}
