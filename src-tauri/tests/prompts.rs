//! Questions of the real git, answered through the real helper program.

#![allow(clippy::unwrap_used)]

mod support;

use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

use jsi_git_app::{
    commands::console::{self, ConsoleResult},
    error::{AppErrorKind, AppResult},
    events::AppEvent,
    ids::{OpId, RepoId},
    prompt::{
        EditorFallback, EditorFile, EditorPlan, EditorRequest, Limits, PromptAnswer, PromptOutcome,
        PromptRequest, binding::Reach, classify::PromptKind,
    },
    secrets::Remember,
};
use support::{App, Options};

const PASSWORD: &str = "hunter2-é \"quoted\"";

/// A server that shows its refs to `me` with [`PASSWORD`].
struct Server {
    url: String,
    refused: Arc<AtomicUsize>,
}

fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let mut group = [0; 3];
        group[..chunk.len()].copy_from_slice(chunk);
        let bits = u32::from_be_bytes([0, group[0], group[1], group[2]]);
        for index in 0..4 {
            let sextet = (bits >> (18 - 6 * index)) as usize & 63;
            out.push(if index <= chunk.len() {
                ALPHABET[sextet].into()
            } else {
                '='
            });
        }
    }
    out
}

impl Server {
    fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/repo.git", listener.local_addr().unwrap());
        let refused: Arc<AtomicUsize> = Arc::default();
        let counter = refused.clone();
        std::thread::spawn(move || {
            let expected = format!("Basic {}", base64(format!("me:{PASSWORD}").as_bytes()));
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut lines = BufReader::new(stream.try_clone().unwrap()).lines();
                let request = lines.next().unwrap().unwrap();
                let headers: Vec<String> = lines
                    .map(Result::unwrap)
                    .take_while(|line| !line.is_empty())
                    .collect();
                let given = headers.iter().find_map(|line| {
                    let (name, value) = line.split_once(": ")?;
                    name.eq_ignore_ascii_case("authorization").then_some(value)
                });
                let (status, body) = if given != Some(&*expected) {
                    counter.fetch_add(usize::from(given.is_some()), Ordering::SeqCst);
                    (
                        "401 Unauthorized\r\nWWW-Authenticate: Basic realm=\"x\"",
                        "",
                    )
                } else if request.contains("/info/refs") {
                    (
                        "200 OK\r\nContent-Type: text/plain",
                        "1111111111111111111111111111111111111111\trefs/heads/main\n",
                    )
                } else {
                    ("404 Not Found", "")
                };
                let length = body.len();
                write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n{body}"
                )
                .unwrap();
            }
        });
        Self { url, refused }
    }
}

async fn list_remote(app: &App, repo_id: &RepoId, server: &Server) -> AppResult<String> {
    let url = server.url.clone();
    app.state
        .read(repo_id, "test")
        .reaching(Reach::Url(server.url.clone()))
        .run(|git| async move { Ok(git.read("ls-remote").rev(url).run().await?.text()) })
        .await
}

async fn next_prompt(app: &App) -> PromptRequest {
    app.wait(|event| match event {
        AppEvent::PromptRequest(request) => Some(request),
        _ => None,
    })
    .await
}

async fn next_editor(app: &App) -> EditorRequest {
    app.wait(|event| match event {
        AppEvent::EditorRequest(request) => Some(request),
        _ => None,
    })
    .await
}

async fn next_outcome(app: &App) -> PromptOutcome {
    app.wait(|event| match event {
        AppEvent::PromptClosed(closed) => Some(closed.outcome),
        _ => None,
    })
    .await
}

fn answer(app: &App, request: &PromptRequest, value: &str, remember: Remember) {
    let answer = PromptAnswer::Value {
        value: value.to_owned().into(),
        remember,
    };
    app.state.prompts.reply(&request.id, answer).unwrap();
}

/// Answers the two questions of git, and returns them.
async fn log_in(app: &App, password: &str, remember: Remember) -> (PromptRequest, PromptRequest) {
    let username = next_prompt(app).await;
    answer(app, &username, "me", remember);
    let secret = next_prompt(app).await;
    answer(app, &secret, password, remember);
    (username, secret)
}

#[tokio::test(flavor = "multi_thread")]
async fn password_over_http() {
    let app = App::new().await;
    let (_, id) = app.repo("r").await;
    let server = Server::start();
    let (refs, (username, password)) = tokio::join!(
        list_remote(&app, &id, &server),
        log_in(&app, PASSWORD, Remember::No)
    );
    assert!(refs.unwrap().ends_with("refs/heads/main"));
    assert_eq!(username.kind, PromptKind::Username);
    assert_eq!(username.repo_id, Some(id.clone()));
    assert!(username.can_remember && !username.is_retry);
    assert_eq!(password.kind, PromptKind::Password);
    assert_eq!(password.username.as_deref(), Some("me"));
    assert!(server.url.contains(&password.host.unwrap()));
    assert!(!app.everything_sent().contains("hunter2"));

    // Not remembered.
    let (refs, _) = tokio::join!(
        list_remote(&app, &id, &server),
        log_in(&app, PASSWORD, Remember::Keyring)
    );
    refs.unwrap();
    assert_eq!(app.state.vault.list().len(), 2);

    // Remembered: nobody answers this time.
    list_remote(&app, &id, &server).await.unwrap();
    assert_eq!(server.refused.load(Ordering::SeqCst), 0);
    assert!(!app.everything_sent().contains("hunter2"));
}

/// Git itself is recognised, by the way it starts the helper: ssh would not get this password.
#[tokio::test(flavor = "multi_thread")]
async fn a_stored_password_next_to_an_ssh_remote() {
    let app = App::new().await;
    let (repo, id) = app.repo("r").await;
    let server = Server::start();
    repo.run(&["remote", "add", "origin", &server.url]);
    repo.run(&["remote", "add", "other", "ssh://git@evil.example/a.git"]);
    let list = || run_console(&app, &id, &["ls-remote", "origin"]);
    let (result, _) = tokio::join!(list(), log_in(&app, PASSWORD, Remember::Keyring));
    assert_eq!(result.unwrap().exit_code, 0);
    assert_eq!(app.state.vault.list().len(), 2);

    app.seen.lock().unwrap().clear();
    assert_eq!(list().await.unwrap().exit_code, 0);
    let asked = |event: &AppEvent| matches!(event, AppEvent::PromptRequest(_));
    assert!(!app.seen.lock().unwrap().iter().any(asked));
}

#[tokio::test(flavor = "multi_thread")]
async fn wrong_password() {
    let app = App::new().await;
    let (_, id) = app.repo("r").await;
    let server = Server::start();
    let (result, _) = tokio::join!(
        list_remote(&app, &id, &server),
        log_in(&app, "wrong", Remember::Keyring)
    );
    let error = result.unwrap_err();
    assert!(
        error.is_git(git_core::GitErrorKind::AuthFailed),
        "{error:?}"
    );
    assert!(app.state.vault.list().is_empty());

    // A stored password that does not work any more is forgotten.
    let (result, _) = tokio::join!(
        list_remote(&app, &id, &server),
        log_in(&app, PASSWORD, Remember::Keyring)
    );
    result.unwrap();
    for credential in app.state.vault.list() {
        if credential.key().starts_with("password") {
            app.state
                .vault
                .remember(&credential, "old".to_owned().into(), Remember::Keyring)
                .await
                .unwrap();
        }
    }
    list_remote(&app, &id, &server).await.unwrap_err();
    assert!(app.state.vault.list().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn no_answer() {
    let app = App::with(Options {
        limits: Limits {
            prompt: Duration::from_millis(500),
            ..Limits::default()
        },
        ..Options::default()
    })
    .await;
    let (_, id) = app.repo("r").await;
    let server = Server::start();

    let (result, prompt) = tokio::join!(list_remote(&app, &id, &server), async {
        let prompt = next_prompt(&app).await;
        app.state
            .prompts
            .reply(&prompt.id, PromptAnswer::Cancel)
            .unwrap();
        prompt
    });
    assert!(result.unwrap_err().is_cancelled());
    let late = app.state.prompts.reply(&prompt.id, PromptAnswer::Cancel);
    assert!(late.unwrap_err().is(AppErrorKind::PromptClosed));
    assert_eq!(next_outcome(&app).await, PromptOutcome::Cancelled);

    let (result, outcome) = tokio::join!(list_remote(&app, &id, &server), next_outcome(&app));
    assert!(result.unwrap_err().is_cancelled());
    assert_eq!(outcome, PromptOutcome::Expired);
    assert_eq!(app.state.prompts.open(), Default::default());
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelling_the_operation_closes_the_question() {
    let app = App::new().await;
    let (_, id) = app.repo("r").await;
    let server = Server::start();
    let op_id = OpId::new();
    let url = server.url.clone();
    let operation = app
        .state
        .read(&id, "test")
        .op(Some(op_id.clone()))
        .run(|git| async move { git.read("ls-remote").rev(url).run().await });
    let (result, outcome) = tokio::join!(operation, async {
        next_prompt(&app).await;
        app.state.operations.cancel(&op_id);
        next_outcome(&app).await
    });
    assert!(result.unwrap_err().is_cancelled());
    assert_eq!(outcome, PromptOutcome::Abandoned);
}

async fn run_console(app: &App, id: &RepoId, args: &[&str]) -> AppResult<ConsoleResult> {
    let args = args.iter().map(|arg| (*arg).to_owned()).collect();
    console::run(&app.state, id, OpId::new(), args, false).await
}

#[tokio::test(flavor = "multi_thread")]
async fn writing_a_message() {
    let app = App::new().await;
    let (repo, id) = app.repo("un dépôt").await;
    repo.write("a.txt", "two\n");

    let (result, request) = tokio::join!(run_console(&app, &id, &["commit", "-a"]), async {
        let request = next_editor(&app).await;
        let content = Some("Deuxième\n\nLe corps\n".to_owned());
        app.state
            .prompts
            .reply_editor(&request.id, content)
            .unwrap();
        request
    });
    assert_eq!(result.unwrap().exit_code, 0);
    assert_eq!(request.file, EditorFile::CommitMessage);
    assert!(request.content.contains("a.txt"));
    assert_eq!(
        repo.run(&["log", "-1", "--format=%B"]).trim(),
        "Deuxième\n\nLe corps"
    );

    // Refusing cancels the commit.
    repo.write("a.txt", "three\n");
    let head = repo.rev("HEAD");
    let (result, ()) = tokio::join!(run_console(&app, &id, &["commit", "-a"]), async {
        let request = next_editor(&app).await;
        app.state.prompts.reply_editor(&request.id, None).unwrap();
    });
    assert!(result.unwrap_err().is_cancelled());
    assert_eq!(repo.rev("HEAD"), head);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_prepared_rebase() {
    let app = App::new().await;
    let (repo, id) = app.repo("r").await;
    let second = repo.commit_file("b.txt", "b\n", "second");
    let third = repo.commit_file("c.txt", "c\n", "third");
    let plan = EditorPlan::new(EditorFallback::Cancel)
        .with(
            EditorFile::RebaseTodo,
            format!("reword {second}\nsquash {third}\n"),
        )
        .with(EditorFile::CommitMessage, "reworded\n")
        .with(EditorFile::CommitMessage, "both\n");
    app.state
        .write(&id, "test")
        .editor(plan)
        .run(|git| async move {
            git.write("rebase")
                .args(["--interactive", "HEAD~2"])
                .run()
                .await
        })
        .await
        .unwrap();
    assert_eq!(repo.run(&["log", "--format=%s"]).trim(), "both\nfirst");
    assert!(repo.exists("c.txt"));
}

/// ssh reads its askpass from the environment, not from git.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn passphrase_of_an_ssh_key() {
    use std::os::unix::fs::PermissionsExt;

    let app = App::new().await;
    let (repo, id) = app.repo("r").await;
    let key = repo.path().join("key");
    #[allow(clippy::disallowed_methods)] // Not git.
    let created = std::process::Command::new("ssh-keygen")
        .args(["-q", "-t", "ed25519", "-N", PASSWORD, "-C", "test", "-f"])
        .arg(&key)
        .status();
    if !created.is_ok_and(|status| status.success()) {
        eprintln!("skipped: ssh-keygen is not installed");
        return;
    }
    // A hook runs with the environment that git gives to ssh. No terminal: it has to ask.
    repo.write(
        ".git/hooks/pre-commit",
        "#!/bin/sh\nexec ssh-keygen -y -f key >public </dev/null\n",
    );
    let hook = repo.path().join(".git/hooks/pre-commit");
    std::fs::set_permissions(hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    let commit = app.state.write(&id, "test").run(|git| async move {
        git.write("commit")
            .args(["--allow-empty", "--message=x"])
            .run()
            .await
    });
    let (result, request) = tokio::join!(commit, async {
        let request = next_prompt(&app).await;
        answer(&app, &request, PASSWORD, Remember::No);
        request
    });
    result.unwrap();
    assert_eq!(request.kind, PromptKind::Passphrase);
    assert_eq!(repo.read("public"), repo.read("key.pub"));
}

/// Nobody is there to answer an operation that runs by itself.
#[tokio::test(flavor = "multi_thread")]
async fn background_operations_do_not_ask() {
    let app = App::new().await;
    let (repo, id) = app.repo("r").await;
    let server = Server::start();
    repo.run(&["remote", "add", "origin", &server.url]);
    app.state.fetch_in_background(&id, false).await;
    let asked = |event: &AppEvent| matches!(event, AppEvent::PromptRequest(_));
    assert!(!app.seen.lock().unwrap().iter().any(asked));
    // The socket disappears with the app.
    app.state.shut_down().await;
    let error = list_remote(&app, &id, &server).await.unwrap_err();
    assert!(error.is(AppErrorKind::ShuttingDown));
}
