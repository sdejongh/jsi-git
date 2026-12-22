#![allow(clippy::unwrap_used)]

#[cfg(unix)]
use std::time::{Duration, Instant};
use std::{
    ops::ControlFlow,
    sync::{Arc, Mutex},
};

use git_core::{
    GitErrorKind, RepoPath,
    runner::{CommandRecord, StreamEvent},
    testkit::Sandbox,
};
use tokio_util::sync::CancellationToken;

/// Makes `git <name>` run a shell script.
#[cfg(unix)]
fn alias(sandbox: &Sandbox, name: &str, script: &str) {
    sandbox.set_global_config(&format!("alias.{name}"), &format!("!{script}"));
}

#[tokio::test]
async fn failures_are_classified_with_real_git() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await;

    let error = git
        .write("commit")
        .args(["-m", "x"])
        .run()
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::NothingToCommit);
    assert_eq!(error.exit_code, Some(1));
    assert_eq!(error.command.as_deref(), Some("git commit -m x"));

    let error = git
        .read("log")
        .rev("nope")
        .paths([])
        .run()
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::RevisionNotFound);

    let outside = sandbox.git(sandbox.path()).await;
    let error = outside.read("status").run().await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::NotARepository);

    let missing = sandbox.git(sandbox.path().join("missing")).await;
    let error = missing.read("status").run().await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::DirectoryNotFound);

    repo.write(".git/index.lock", "");
    repo.write("a", "a");
    let error = git.write("add").arg("--all").run().await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::LockHeld);
}

#[tokio::test]
async fn push_failures_are_classified() {
    let sandbox = Sandbox::new();
    let origin = sandbox.bare("origin");
    let first = sandbox.clone_of(&origin, "first");
    first.commit_file("a", "1", "one");
    first.run(&["push", "--quiet", "--set-upstream", "origin", "main"]);
    let second = sandbox.clone_of(&origin, "second");
    first.commit_file("a", "2", "two");
    first.run(&["push", "--quiet"]);
    second.commit_file("a", "3", "three");

    let git = second.git().await;
    let error = git.write("push").run().await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::NonFastForward);
    let error = git
        .write("push")
        .arg("--force-with-lease")
        .run()
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::LeaseRejected);

    second.branch("no-upstream");
    let error = git.write("push").run().await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::NoUpstream);
}

#[cfg(unix)]
#[tokio::test]
async fn a_failing_hook_is_recognised() {
    use std::os::unix::fs::PermissionsExt;
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.write("a", "a");
    repo.stage_all();
    repo.write(
        ".git/hooks/pre-commit",
        "#!/bin/sh\necho 'fatal: Connection refused' >&2\nexit 1\n",
    );
    let hook = repo.path().join(".git/hooks/pre-commit");
    std::fs::set_permissions(hook, std::fs::Permissions::from_mode(0o755)).unwrap();

    let error = repo
        .git()
        .await
        .write("commit")
        .args(["-m", "x"])
        .run()
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::HookFailed);
    assert!(error.stderr.contains("Connection refused"));
}

#[tokio::test]
async fn options_cannot_be_injected() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "a", "one");
    let git = repo.git().await;

    let error = git
        .read("log")
        .rev("--output=pwned")
        .run()
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::InvalidInput);

    // A path is only ever itself, whatever it looks like.
    repo.write("--help", "x");
    repo.write("z", "x");
    let paths = ["--help"].map(|path| RepoPath::try_from(path).unwrap());
    git.write("add").paths(&paths).run().await.unwrap();
    assert_eq!(repo.run(&["diff", "--cached", "--name-only"]), "--help\n");
    let star = [RepoPath::from_git("*")];
    let error = git.write("add").paths(&star).run().await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::PathNotFound);
    let error = git
        .write("add")
        .paths_from_stdin(&star)
        .run()
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitErrorKind::PathNotFound);
}

#[tokio::test]
async fn hostile_user_config_does_not_change_the_output() {
    let sandbox = Sandbox::new();
    for (key, value) in [
        ("color.ui", "always"),
        ("color.diff", "always"),
        ("core.quotePath", "true"),
        ("core.pager", "exit 1"),
        ("diff.noprefix", "true"),
    ] {
        sandbox.set_global_config(key, value);
    }
    let repo = sandbox.repo("repo");
    repo.commit_file("é", "a\n", "one");
    repo.write("é", "b\n");
    let git = repo.git().await;
    let diff = git.read("diff").run().await.unwrap().text();
    assert!(diff.starts_with("diff --git a/é b/é\n"), "{diff}");
    assert!(!diff.contains('\x1b'));
}

#[tokio::test]
async fn searches_ignore_case_of_accented_letters() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "a", "Été");
    let git = repo.git().await;
    let log = git.read("log").args(["-i", "--grep=été", "--format=%s"]);
    assert_eq!(log.run().await.unwrap().text(), "Été");
}

#[tokio::test]
async fn large_input_and_output_do_not_deadlock() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    // `cat-file --batch-check` answers each line as it reads it: both pipes fill up.
    let input = "0000000000000000000000000000000000000000\n".repeat(100_000);
    let output = git
        .read("cat-file")
        .arg("--batch-check")
        .stdin(input)
        .run()
        .await
        .unwrap();
    assert_eq!(output.text().lines().count(), 100_000);
}

#[tokio::test]
async fn output_can_be_limited_and_streamed() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.generate_history(5_000, 3);
    let git = repo.git().await;

    let output = git
        .read("log")
        .arg("--format=%H")
        .max_stdout(100)
        .run()
        .await
        .unwrap();
    assert!(output.truncated);
    assert_eq!(output.stdout.len(), 100);

    let mut count = 0;
    let output = git
        .read("log")
        .args(["-z", "--format=%H"])
        .stream(0, |event| {
            if let StreamEvent::Stdout(id) = event {
                assert_eq!(id.len(), 40);
                count += 1;
            }
            ControlFlow::Continue(())
        })
        .await
        .unwrap();
    assert!(!output.truncated);
    assert_eq!(count, 5_000);

    let mut count = 0;
    let output = git
        .read("log")
        .stream(b'\n', |_| {
            count += 1;
            if count == 10 {
                ControlFlow::Break(())
            } else {
                ControlFlow::Continue(())
            }
        })
        .await
        .unwrap();
    assert!(output.truncated);
    assert_eq!(count, 10);
}

#[cfg(unix)]
#[tokio::test]
async fn cancelling_kills_the_whole_process_group() {
    let sandbox = Sandbox::new();
    let pid_file = sandbox.path().join("pid");
    // The grandchild ignores the polite request, like a stuck hook would.
    alias(
        &sandbox,
        "slow",
        &format!(
            "sh -c 'trap \"\" TERM; echo $$ > {}; while :; do sleep 0.05; done'",
            pid_file.display()
        ),
    );
    let repo = sandbox.repo("repo");

    for drop_the_future in [false, true] {
        let _ = std::fs::remove_file(&pid_file);
        let cancel = CancellationToken::new();
        let git = repo.git().await.with_cancel(cancel.clone());
        let task = tokio::spawn(async move { git.write("slow").run().await });
        let pid = loop {
            match std::fs::read_to_string(&pid_file) {
                Ok(pid) if pid.ends_with('\n') => break pid.trim().to_owned(),
                _ => tokio::time::sleep(Duration::from_millis(10)).await,
            }
        };
        let start = Instant::now();
        if drop_the_future {
            task.abort();
            assert!(task.await.unwrap_err().is_cancelled());
        } else {
            cancel.cancel();
            let error = task.await.unwrap().unwrap_err();
            assert_eq!(error.kind, GitErrorKind::Cancelled);
        }
        while process_is_alive(&pid) {
            assert!(start.elapsed() < Duration::from_secs(10), "{pid} survived");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }
}

#[cfg(unix)]
fn process_is_alive(pid: &str) -> bool {
    match std::fs::read_to_string(format!("/proc/{pid}/stat")) {
        // A zombie waiting for init to collect it is dead.
        Ok(stat) => !stat.contains(") Z "),
        Err(_) => false,
    }
}

#[tokio::test]
async fn a_cancelled_handle_runs_nothing() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let cancel = CancellationToken::new();
    cancel.cancel();
    let git = repo.git().await.with_cancel(cancel);
    let error = git.read("status").run().await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::Cancelled);
}

#[cfg(unix)]
#[tokio::test]
async fn a_background_process_does_not_block_the_command() {
    let sandbox = Sandbox::new();
    // A name that is no git command, which would run instead of the alias.
    alias(&sandbox, "start-in-background", "echo started; sleep 30 &");
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    let start = Instant::now();
    let output = git.write("start-in-background").run().await.unwrap();
    assert_eq!(output.text(), "started");
    assert!(start.elapsed() < Duration::from_secs(5));
}

#[tokio::test]
async fn commands_are_observed_without_credentials() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let records: Arc<Mutex<Vec<CommandRecord>>> = Arc::default();
    let sink = records.clone();
    let git = repo.git().await.with_observer(Arc::new(move |record| {
        sink.lock().unwrap().push(record.clone())
    }));
    let url = "https://user:s3cret@invalid.invalid/x";
    let _ = git.write("remote").args(["add", "origin", url]).run().await;
    let error = git.read("nonsense").arg(url).run().await.unwrap_err();
    assert!(!format!("{error:?}").contains("s3cret"));

    let records = records.lock().unwrap();
    assert_eq!(records.len(), 4);
    assert_eq!(records[0].id, records[1].id);
    assert_eq!(records[0].result, None);
    assert_eq!(records[1].result.as_ref().unwrap().exit_code, Some(0));
    assert_eq!(records[3].result.as_ref().unwrap().exit_code, Some(1));
    assert_eq!(
        records[0].command,
        "git remote add origin https://***@invalid.invalid/x"
    );
    assert!(!format!("{records:?}").contains("s3cret"));
}

#[tokio::test]
async fn progress_is_reported_and_kept_out_of_the_messages() {
    let sandbox = Sandbox::new();
    let origin = sandbox.repo("origin");
    origin.generate_history(2_000, 3);
    let phases: Arc<Mutex<Vec<String>>> = Arc::default();
    let sink = phases.clone();
    let git = sandbox
        .git(sandbox.path())
        .await
        .with_progress(move |progress| sink.lock().unwrap().push(progress.phase));
    let output = git
        .write("clone")
        .progress()
        .args(["--no-local", "origin", "copy"])
        .run()
        .await
        .unwrap();
    let phases = phases.lock().unwrap();
    assert!(
        phases.iter().any(|phase| phase == "Receiving objects"),
        "{phases:?}"
    );
    assert!(!output.stderr.contains("Receiving"), "{}", output.stderr);
    assert!(output.stderr.contains("Cloning into 'copy'"));
}

#[tokio::test]
async fn subcommands_are_detected() {
    let sandbox = Sandbox::new();
    let git = sandbox.git(sandbox.path()).await;
    assert!(git.has_subcommand("commit").await.unwrap());
    assert!(!git.has_subcommand("does-not-exist").await.unwrap());
}

#[tokio::test]
async fn ref_name_rules_match_git() {
    use git_core::validate::BranchName;
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let names = [
        "main",
        "feat/x",
        "é",
        "a.b",
        "a..b",
        ".a",
        "a/.b",
        "a.lock",
        "a.lock/b",
        "a.",
        "a/",
        "/a",
        "a//b",
        "a b",
        "a~b",
        "a^b",
        "a:b",
        "a?b",
        "a*b",
        "a[b",
        "a\\b",
        "a@{b",
        "a@b",
        "-a",
        "a-",
        "a\tb",
        "a\x7fb",
        "HEAD",
        "refs/heads/x",
        "a{b",
        "a,b",
        "(x)",
        "a/@",
        "a.locked",
    ];
    for name in names {
        let git = repo.try_run(&["check-ref-format", "--branch", name]).code == 0;
        assert_eq!(BranchName::new(name).is_ok(), git, "{name:?}");
    }
}
