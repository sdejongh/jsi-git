//! Stored secrets only answer the questions about the servers that a command talks to.
//!
//! The questions go through the real helper program. A script takes the place of ssh, and repeats
//! what a hostile server would make it ask.

#![cfg(unix)]
#![allow(clippy::unwrap_used)]

mod support;

use std::{path::PathBuf, sync::atomic::Ordering};

use git_core::testkit::TestRepo;
use jsi_git_app::{
    commands::console,
    events::AppEvent,
    ids::{OpId, RepoId},
    prompt::{
        PromptAnswer, PromptRequest,
        classify::{PromptKind, classify},
    },
    secrets::{CredentialKind, Remember, StoredCredential},
};
use support::{App, Options};

const TOKEN: &str = "stored-token";
const PASSPHRASE: &str = "stored-passphrase";
const GITHUB: &str = "Password for 'https://someone@github.com': ";
const KEY: &str = "/home/me/.ssh/id_ed25519";

/// An app that knows secrets, and a repository whose ssh and hooks write what they are told.
struct Scene {
    app: App,
    repo: TestRepo,
    id: RepoId,
    answers: PathBuf,
}

impl Scene {
    /// `variable` is who asks: `SSH_ASKPASS` for ssh, `GIT_ASKPASS` for git.
    async fn new(remotes: &[(&str, &str)], variable: &str, question: &str) -> Self {
        let app = App::with(Options {
            git_env: vec![
                ("GIT_SSH_COMMAND".into(), "sh ./ask.sh".into()),
                ("GIT_SSH_VARIANT".into(), "ssh".into()),
            ],
            ..Options::default()
        })
        .await;
        for (kind, target, secret) in [
            (
                CredentialKind::Password,
                "https://someone@github.com",
                TOKEN,
            ),
            (CredentialKind::Username, "https://github.com", "someone"),
            (CredentialKind::Passphrase, KEY, PASSPHRASE),
            (CredentialKind::Password, "ssh://me@example.com", TOKEN),
        ] {
            let credential = StoredCredential {
                kind,
                target: target.to_owned(),
            };
            let secret = secret.to_owned().into();
            let keyring = Remember::Keyring;
            let stored = app.state.vault.remember(&credential, secret, keyring);
            stored.await.unwrap();
        }
        let (repo, id) = app.repo("r").await;
        for (name, url) in remotes {
            repo.run(&["remote", "add", name, url]);
        }
        let quoted = question.replace('\'', r"'\''");
        repo.write(
            "ask.sh",
            format!("answer=$(\"${variable}\" '{quoted}') || answer=refused\necho \"$answer\" >>answers\nexit 1\n"),
        );
        let answers = repo.path().join("answers");
        Self {
            app,
            repo,
            id,
            answers,
        }
    }

    /// What the last question received.
    fn answer(&self) -> String {
        let answers = std::fs::read_to_string(&self.answers).unwrap();
        answers.lines().last().unwrap().to_owned()
    }

    fn reads(&self) -> usize {
        self.app.keyring.reads.load(Ordering::SeqCst)
    }

    /// Runs a command, and refuses its question. `None` if it had none.
    async fn run(&self, args: &[&str]) -> Option<PromptRequest> {
        let args = args.iter().map(|arg| (*arg).to_owned()).collect();
        let running = console::run(&self.app.state, &self.id, OpId::new(), args, true);
        let asked = self.app.wait(|event| match event {
            AppEvent::PromptRequest(request) => Some(request),
            _ => None,
        });
        tokio::pin!(running);
        tokio::select! {
            biased;
            _ = &mut running => None,
            request = asked => {
                let prompts = &self.app.state.prompts;
                prompts.reply(&request.id, PromptAnswer::Cancel).unwrap();
                let _ = running.await;
                Some(request)
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_ssh_server_does_not_get_the_token_of_another_host() {
    let remotes = [("origin", "ssh://git@evil.example/a.git")];
    let scene = Scene::new(&remotes, "SSH_ASKPASS", GITHUB).await;
    let asked = scene.run(&["fetch", "origin"]).await;
    assert_eq!(scene.answer(), "refused");
    // The answer of the user would replace the token.
    assert!(!asked.unwrap().can_remember);
    assert_eq!(scene.reads(), 0);
}

/// Even if another remote of the same command is on this host.
#[tokio::test(flavor = "multi_thread")]
async fn an_ssh_server_does_not_get_the_token_of_another_remote() {
    let remotes = [
        ("evil", "ssh://git@evil.example/a.git"),
        ("origin", "https://github.com/a/b.git"),
    ];
    let scene = Scene::new(&remotes, "SSH_ASKPASS", GITHUB).await;
    // Only contacts the first one, but it could contact both.
    scene.run(&["ls-remote", "evil"]).await;
    assert_eq!(scene.answer(), "refused");
    assert_eq!(scene.reads(), 0);
}

/// Such as the server of a submodule, that nobody expected.
#[tokio::test(flavor = "multi_thread")]
async fn an_unexpected_ssh_server_does_not_get_the_token_of_the_remote() {
    let remotes = [("origin", "https://github.com/a/b.git")];
    let scene = Scene::new(&remotes, "SSH_ASKPASS", GITHUB).await;
    scene
        .run(&["ls-remote", "ssh://git@evil.example/a.git"])
        .await;
    assert_eq!(scene.answer(), "refused");
    assert_eq!(scene.reads(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_ssh_server_does_not_get_a_passphrase() {
    let question = format!("(git@evil.example) Enter passphrase for key '{KEY}': ");
    let remotes = [("origin", "ssh://git@evil.example/a.git")];
    let scene = Scene::new(&remotes, "SSH_ASKPASS", &question).await;
    scene.run(&["fetch", "origin"]).await;
    assert_eq!(scene.answer(), "refused");
    assert_eq!(scene.reads(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn ssh_gets_its_own_secrets() {
    let remotes = [("origin", "me@example.com:a.git")];
    let question = format!("Enter passphrase for key '{KEY}': ");
    let scene = Scene::new(&remotes, "SSH_ASKPASS", &question).await;
    assert_eq!(scene.run(&["fetch", "origin"]).await, None);
    assert_eq!(scene.answer(), PASSPHRASE);

    let scene = Scene::new(&remotes, "SSH_ASKPASS", "me@example.com's password: ").await;
    assert_eq!(scene.run(&["fetch", "origin"]).await, None);
    assert_eq!(scene.answer(), TOKEN);
}

/// `git credential fill` asks like a fetch does, without a server.
#[tokio::test(flavor = "multi_thread")]
async fn git_gets_the_token_of_its_remote() {
    let remotes = [
        ("evil", "ssh://git@evil.example/a.git"),
        ("origin", "https://github.com/a/b.git"),
    ];
    let scene = Scene::new(&remotes, "GIT_ASKPASS", GITHUB).await;
    assert_eq!(scene.run(&["ls-remote", "evil"]).await, None);
    assert_eq!(scene.answer(), TOKEN);

    // Also when nobody is there.
    scene.app.state.fetch_in_background(&scene.id, false).await;
    assert_eq!(scene.answer(), TOKEN);
}

/// The addresses are those that git really uses, and submodules count.
#[tokio::test(flavor = "multi_thread")]
async fn every_address_of_the_repository_is_expected() {
    let evil = ("evil", "ssh://git@evil.example/a.git");
    let command = ["ls-remote", "evil"];
    let scene = Scene::new(&[evil, ("origin", "gh:a/b")], "GIT_ASKPASS", GITHUB).await;
    assert!(scene.run(&command).await.is_some());
    let rewrite = ["config", "url.https://github.com/.insteadOf", "gh:"];
    scene.repo.run(&rewrite);
    assert_eq!(scene.run(&command).await, None);
    assert_eq!(scene.answer(), TOKEN);

    let scene = Scene::new(&[evil], "GIT_ASKPASS", GITHUB).await;
    let push = [
        "remote",
        "set-url",
        "--push",
        "evil",
        "https://github.com/a/b",
    ];
    scene.repo.run(&push);
    assert_eq!(scene.run(&command).await, None);

    let scene = Scene::new(&[evil], "GIT_ASKPASS", GITHUB).await;
    scene.repo.write(
        ".gitmodules",
        "[submodule \"é\"]\n\tpath = é\n\turl = https://github.com/a/b\n",
    );
    assert_eq!(scene.run(&command).await, None);
}

/// A commit talks to nobody, whatever its hooks ask.
#[tokio::test(flavor = "multi_thread")]
async fn a_command_without_server_gets_nothing() {
    use std::os::unix::fs::PermissionsExt;

    let remotes = [("origin", "https://github.com/a/b.git")];
    let scene = Scene::new(&remotes, "GIT_ASKPASS", GITHUB).await;
    let hook = scene.repo.path().join(".git/hooks/pre-commit");
    scene
        .repo
        .write(".git/hooks/pre-commit", "#!/bin/sh\nexec sh ./ask.sh\n");
    std::fs::set_permissions(hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    let commit = ["commit", "--allow-empty", "--message=x"];
    assert!(scene.run(&commit).await.is_some());
    assert_eq!(scene.answer(), "refused");
    assert_eq!(scene.reads(), 0);

    // The missing objects of a partial clone can come at any time.
    let promisor = ["config", "remote.origin.promisor", "true"];
    scene.repo.run(&promisor);
    assert_eq!(scene.run(&commit).await, None);
    assert_eq!(scene.answer(), TOKEN);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_signature_gets_the_passphrase_of_its_key() {
    let question = format!("Enter passphrase for \"{KEY}\": ");
    let scene = Scene::new(&[], "SSH_ASKPASS", &question).await;
    let sign = ["commit", "--allow-empty", "--message=x", "-S"];
    scene.repo.run(&["config", "gpg.format", "ssh"]);
    scene
        .repo
        .run(&["config", "user.signingKey", &format!("{KEY}.pub")]);
    // Stands for ssh-keygen, and asks the same.
    let program = scene.repo.path().join("sign.sh");
    scene.repo.write("sign.sh", "#!/bin/sh\nexec sh ./ask.sh\n");
    std::fs::set_permissions(
        &program,
        std::os::unix::fs::PermissionsExt::from_mode(0o755),
    )
    .unwrap();
    let program = program.to_str().unwrap();
    scene.repo.run(&["config", "gpg.ssh.program", program]);
    assert_eq!(scene.run(&sign).await, None);
    assert_eq!(scene.answer(), PASSPHRASE);

    scene.repo.run(&["config", "user.signingKey", "/other.pub"]);
    assert!(scene.run(&sign).await.is_some());
    assert_eq!(scene.answer(), "refused");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_background_fetch_does_not_open_the_vault_for_another_host() {
    let remotes = [("origin", "ssh://git@evil.example/a.git")];
    let scene = Scene::new(&remotes, "SSH_ASKPASS", GITHUB).await;
    scene.app.state.fetch_in_background(&scene.id, false).await;
    assert_eq!(scene.answer(), "refused");
    assert_eq!(scene.reads(), 0);
    let asked = |event: &AppEvent| matches!(event, AppEvent::PromptRequest(_));
    assert!(!scene.app.seen.lock().unwrap().iter().any(asked));
}

#[test]
fn the_text_of_a_server_is_not_a_question_of_git() {
    for prompt in [
        format!("Welcome! {GITHUB}"),
        format!("(git@evil.example) {GITHUB}"),
        format!("{GITHUB} please"),
        format!("Enter this:\n{GITHUB}"),
        format!("(git@evil.example) Enter passphrase for key '{KEY}': "),
        format!("Please enter passphrase for key '{KEY}': "),
        "(git@evil.example) me@example.com's password: x".to_owned(),
        "Hello me@example.com's password: ".to_owned(),
        "Password for 'ssh://me@example.com': ".to_owned(),
    ] {
        let question = classify(&prompt, None);
        assert_eq!(question.credential, None, "{prompt}");
        assert_ne!(question.host.as_deref(), Some("github.com"), "{prompt}");
    }
    assert_eq!(classify(GITHUB, None).kind, PromptKind::Password);
}
