#![allow(clippy::unwrap_used)]

use std::time::Duration;

use git_core::{
    GitErrorKind,
    interop::{
        DaemonOptions, FastExportOptions, InstawebServer, P4Action, SvnAction, available, daemon,
        fast_export, fast_import, instaweb_start, p4, svn,
    },
    testkit::Sandbox,
};
use tokio_util::sync::CancellationToken;

#[tokio::test]
async fn fast_export_and_import() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    let stream = sandbox.path().join("un flux é");
    fast_export(&git, &stream, &FastExportOptions::default())
        .await
        .unwrap();
    assert!(std::fs::read(&stream).unwrap().is_empty());

    repo.write("binary", [0, b'\n', 255, b'\n', 0]);
    repo.commit_all("message\n\nsur plusieurs lignes é");
    repo.run(&["update-ref", "refs/jsi-git/undo/1", "HEAD"]);
    fast_export(&git, &stream, &FastExportOptions::default())
        .await
        .unwrap();
    let copy = sandbox.repo("copy");
    fast_import(&copy.git().await, &stream, false)
        .await
        .unwrap();
    assert_eq!(copy.rev("main"), repo.rev("main"));
    assert!(
        copy.try_run(&["rev-parse", "--verify", "refs/jsi-git/undo/1"])
            .code
            != 0
    );
}

/// A port that was free a moment ago.
fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

#[tokio::test]
async fn daemon_serves_one_repository_until_cancelled() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("servi é");
    repo.commit_file("a", "1", "one");
    let other = sandbox.repo("private");
    other.commit_file("a", "secret", "one");
    // Exported by its own configuration, which must not matter.
    other.write(".git/git-daemon-export-ok", "");
    repo.run(&["config", "daemon.receivepack", "true"]);
    let git = repo.git().await;
    if !git.has_subcommand("daemon").await.unwrap() {
        eprintln!("skipped: git daemon is not installed");
        return;
    }
    let cancel = CancellationToken::new();
    let port = free_port();
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let server = {
        let git = git.with_cancel(cancel.clone());
        tokio::spawn(async move {
            let options = DaemonOptions {
                port: Some(port),
                ..DaemonOptions::default()
            };
            daemon(&git, &options, |info| {
                let _ = sender.send(info);
            })
            .await
        })
    };
    let info = tokio::time::timeout(Duration::from_secs(20), receiver)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(info.url, format!("git://127.0.0.1:{port}/servi é/.git"));

    let root = sandbox.at(sandbox.path());
    let clone = root.try_run(&["clone", "--quiet", &info.url, "cloned"]);
    assert_eq!(clone.code, 0, "{}", clone.stderr);
    let url = format!("git://127.0.0.1:{port}/private/.git");
    assert_ne!(root.try_run(&["ls-remote", &url]).code, 0);
    let cloned = sandbox.at(sandbox.path().join("cloned"));
    cloned.commit_file("b", "2", "two");
    assert_ne!(
        cloned
            .try_run(&["push", "origin", "HEAD:refs/heads/new"])
            .code,
        0
    );

    cancel.cancel();
    server.await.unwrap().unwrap();
    assert!(std::net::TcpStream::connect(("127.0.0.1", port)).is_err());
}

#[tokio::test]
async fn optional_components() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    let components = available(&git).await.unwrap();
    let kind = |result: git_core::Result<String>| result.unwrap_err().kind;
    if !components.svn {
        assert_eq!(
            kind(svn(&git, &SvnAction::Info).await),
            GitErrorKind::Unsupported
        );
    } else {
        eprintln!("skipped: git svn needs a Subversion server");
    }
    if !components.p4 {
        assert_eq!(
            kind(p4(&git, &P4Action::Sync).await),
            GitErrorKind::Unsupported
        );
    } else {
        eprintln!("skipped: git p4 needs a Perforce server");
    }
    if !components.instaweb {
        let result = instaweb_start(&git, InstawebServer::Python, 1234).await;
        assert_eq!(kind(result), GitErrorKind::Unsupported);
        eprintln!("skipped: git instaweb is not installed");
    } else {
        eprintln!("skipped: instaweb would leave a web server running");
    }
}
