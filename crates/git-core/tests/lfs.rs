#![allow(clippy::unwrap_used)]

use git_core::{
    Git, RepoPath,
    lfs::{
        LfsMigrateOptions, LfsMigration, LfsTransferOptions, fetch, files, info, install, locks,
        migrate, patterns, prune, pull, push, status, track, uninstall, untrack,
    },
    testkit::Sandbox,
    validate::{BranchName, RemoteName},
};

async fn missing(git: &Git) -> bool {
    let installed = info(git).await.unwrap().installed;
    if !installed {
        eprintln!("SKIPPED: git-lfs is not installed");
    }
    !installed
}

#[tokio::test]
async fn track_commit_and_transfer() {
    let sandbox = Sandbox::new();
    let origin = sandbox.bare("origin.git");
    let repo = sandbox.repo("repo");
    // `git lfs track` needs the path of the system attributes, which the sandbox turns off.
    let git = repo.git().await.with_env("GIT_ATTR_NOSYSTEM", "0");
    if missing(&git).await {
        return;
    }
    assert!(!info(&git).await.unwrap().is_configured);
    install(&git, true).await.unwrap();
    assert!(info(&git).await.unwrap().is_configured);
    assert!(patterns(&git).await.unwrap().is_empty());

    track(&git, &["*.bin".to_owned()], false).await.unwrap();
    track(&git, &["-odd name".to_owned()], true).await.unwrap();
    let found = patterns(&git).await.unwrap();
    assert_eq!(found[0].pattern, "*.bin");
    assert_eq!(found[0].source, ".gitattributes");
    assert!(found[1].is_lockable && found[1].pattern.starts_with("-odd"));
    untrack(&git, &["-odd name".to_owned()]).await.unwrap();
    assert_eq!(patterns(&git).await.unwrap().len(), 1);
    assert!(track(&git, &["a\nb".to_owned()], false).await.is_err());

    assert!(files(&git).await.unwrap().is_empty());
    repo.write("données é.bin", [0_u8, 1, 2, 3]);
    repo.stage_all();
    let changes = status(&git).await.unwrap();
    assert!(
        changes
            .iter()
            .any(|change| change.path == RepoPath::try_from("données é.bin").unwrap())
    );
    repo.commit("add");
    let listed = files(&git).await.unwrap();
    assert_eq!(listed[0].path, RepoPath::try_from("données é.bin").unwrap());
    assert_eq!(listed[0].size, 4);
    assert!(listed[0].is_downloaded && listed[0].is_checked_out);

    let remote_url = format!("file://{}", origin.path().display());
    repo.run(&["remote", "add", "origin", &remote_url]);
    let options = LfsTransferOptions {
        remote: Some(RemoteName::new("origin").unwrap()),
        branch: Some(BranchName::new("main").unwrap()),
        all: false,
    };
    // Git for Windows would need another form of URL for the local transfer.
    if cfg!(unix) {
        push(&git, &LfsTransferOptions::default()).await.unwrap();
        push(&git, &options).await.unwrap();
        fetch(&git, &options).await.unwrap();
        pull(&git, None).await.unwrap();
    }
    assert!(prune(&git, true, false).await.is_ok());
    // A directory has no locking API.
    let error = locks(&git, None).await;
    assert!(error.is_err() || error.unwrap().is_empty());
    uninstall(&git, true).await.unwrap();
}

#[tokio::test]
async fn migrate_history() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    if missing(&git).await {
        return;
    }
    let commit = repo.commit_file("big.dat", vec![7_u8; 4096], "big");
    let mut options = LfsMigrateOptions {
        everything: true,
        ..LfsMigrateOptions::default()
    };
    let report = migrate(&git, LfsMigration::Info, &options).await.unwrap();
    assert!(report.contains("*.dat"), "{report}");
    options.include = vec!["*.dat".to_owned()];
    migrate(&git, LfsMigration::Import, &options).await.unwrap();
    assert_ne!(repo.rev("HEAD"), commit);
    assert!(
        repo.run(&["cat-file", "blob", "HEAD:big.dat"])
            .starts_with("version ")
    );
    migrate(&git, LfsMigration::Export, &options).await.unwrap();
    assert_eq!(repo.run(&["cat-file", "-s", "HEAD:big.dat"]).trim(), "4096");
}

#[cfg(unix)]
#[tokio::test]
async fn not_installed_is_a_clear_result() {
    use git_core::{GitErrorKind, runner::GitBinary};

    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let empty = sandbox.path().join("no programs");
    std::fs::create_dir(&empty).unwrap();
    // Its own binary: the list of subcommands is cached per binary.
    let shared = repo.git().await;
    let binary = GitBinary::discover(Some(shared.binary().path()))
        .await
        .unwrap();
    let git = sandbox
        .env()
        .into_iter()
        .fold(Git::new(binary, repo.path()), |git, (key, value)| {
            git.with_env(key, value)
        })
        .with_env("PATH", &empty);
    if git.has_subcommand("lfs").await.unwrap() {
        eprintln!("SKIPPED: git-lfs is in the directory of git itself");
        return;
    }
    let found = info(&git).await.unwrap();
    assert!(!found.installed && found.version.is_none());
    let error = files(&git).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::Unsupported);
    assert_eq!(error.message, "git-lfs is not installed");
}
