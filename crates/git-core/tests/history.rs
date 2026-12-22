#![allow(clippy::unwrap_used)]

use git_core::{
    RepoPath,
    history::{
        DescribeOptions, FileHistoryOptions, LineRange, ShortlogOptions, cherry, describe,
        file_history, line_history, name_rev, shortlog,
    },
    status::ChangeKind,
    testkit::{Sandbox, USER_EMAIL, USER_NAME},
    validate::Revision,
};

fn path(path: &str) -> RepoPath {
    RepoPath::try_from(path).unwrap()
}

fn revision(text: &str) -> Revision {
    Revision::new(text).unwrap()
}

const CODE: &str = "fn first() {\n    1\n}\n\nfn second() {\n    2\n}\n";

#[tokio::test]
async fn files_and_lines_through_renames() {
    let sandbox = Sandbox::new();
    for (key, value) in [
        ("log.follow", "false"),
        ("log.date", "relative"),
        ("diff.noprefix", "true"),
        ("diff.renames", "false"),
        ("format.pretty", "oneline"),
    ] {
        sandbox.set_global_config(key, value);
    }
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    let options = FileHistoryOptions::default();
    let empty = file_history(&git, &path("a"), &options).await.unwrap();
    assert!(empty.entries.is_empty() && !empty.has_more);

    let first = repo.commit_file("old é.rs", CODE, "add");
    repo.commit_file("unrelated", "x", "other");
    repo.run(&["mv", "old é.rs", "new name.rs"]);
    let renamed = repo.commit_all("rename");
    let edited = repo.commit_file(
        "new name.rs",
        CODE.replace("    2", "    22"),
        "edit second",
    );
    let git = repo.git().await;

    let page = file_history(&git, &path("new name.rs"), &options)
        .await
        .unwrap();
    let summary: Vec<_> = page
        .entries
        .iter()
        .map(|entry| (entry.commit.oid.as_str(), entry.change, entry.path.clone()))
        .collect();
    assert_eq!(
        summary,
        [
            (edited.as_str(), ChangeKind::Modified, path("new name.rs")),
            (renamed.as_str(), ChangeKind::Renamed, path("new name.rs")),
            (first.as_str(), ChangeKind::Added, path("old é.rs")),
        ]
    );
    assert_eq!(page.entries[1].original_path, Some(path("old é.rs")));
    let second = FileHistoryOptions {
        skip: 1,
        limit: Some(1),
        ..FileHistoryOptions::default()
    };
    let page = file_history(&git, &path("new name.rs"), &second)
        .await
        .unwrap();
    assert!(page.has_more);
    assert_eq!(page.entries[0].commit.oid, renamed);

    let by_function = LineRange::Function {
        name: "second".to_owned(),
    };
    let by_lines = LineRange::Lines { start: 5, end: 7 };
    for range in [by_function, by_lines] {
        let found = line_history(&git, &path("new name.rs"), &range, None, None)
            .await
            .unwrap();
        let oids: Vec<_> = found.iter().map(|r| r.commit.oid.as_str()).collect();
        assert!(oids.contains(&edited.as_str()) && oids.contains(&first.as_str()));
        assert_eq!(found[0].commit.subject, "edit second");
        assert!(!found[0].hunks.is_empty());
        assert!(found[0].hunks[0].lines.iter().any(|l| l.text == "    22"));
        assert_eq!(found.last().unwrap().path, path("old é.rs"));
    }
    let lines = LineRange::Lines { start: 5, end: 7 };
    let latest = line_history(&git, &path("new name.rs"), &lines, None, Some(1))
        .await
        .unwrap();
    assert_eq!(latest.len(), 1);
    let bad = LineRange::Lines { start: 3, end: 1 };
    assert!(
        line_history(&git, &path("new name.rs"), &bad, None, None)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn names_statistics_and_cherry() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    let options = DescribeOptions::default();
    assert_eq!(describe(&git, None, &options).await.unwrap(), None);
    assert!(
        shortlog(&git, &ShortlogOptions::default())
            .await
            .unwrap()
            .is_empty()
    );

    let first = repo.commit_file("a", "1", "one");
    assert_eq!(describe(&git, None, &options).await.unwrap(), None);
    repo.run(&["tag", "light"]);
    repo.run(&["tag", "-a", "v1", "-m", "v1"]);
    repo.run(&["update-ref", "refs/jsi-git/undo/1", "HEAD"]);
    repo.branch("side");
    let picked = repo.commit_file("b", "1", "picked");
    repo.commit_file("c", "1", "only side");
    repo.switch("main");
    repo.commit_file("d", "1", "main only");
    repo.run(&["cherry-pick", &picked]);
    repo.write("e", "1");
    repo.stage_all();
    repo.run(&[
        "commit",
        "--quiet",
        "-m",
        "by someone",
        "--author=Zoë Zed <z@z>",
    ]);
    let git = repo.git().await;

    let name = describe(&git, None, &options).await.unwrap().unwrap();
    assert!(name.starts_with("v1-3-g"), "{name}");
    let long = DescribeOptions {
        long: true,
        ..options.clone()
    };
    let at = describe(&git, Some(&revision(&first)), &long)
        .await
        .unwrap();
    assert!(at.unwrap().starts_with("v1-0-g"));
    repo.write("a", "dirty");
    let dirty = DescribeOptions {
        dirty: true,
        ..options.clone()
    };
    assert!(
        describe(&git, None, &dirty)
            .await
            .unwrap()
            .unwrap()
            .ends_with("-dirty")
    );

    assert_eq!(
        name_rev(&git, &revision("main~1"))
            .await
            .unwrap()
            .as_deref(),
        Some("main~1")
    );

    let stats = shortlog(&git, &ShortlogOptions::default()).await.unwrap();
    assert_eq!(stats[0].name, USER_NAME);
    assert_eq!((stats[0].email.as_str(), stats[0].commits), (USER_EMAIL, 5));
    assert_eq!((stats[1].name.as_str(), stats[1].commits), ("Zoë Zed", 1));
    let ranged = ShortlogOptions {
        include: vec![revision("side")],
        exclude: vec![revision("v1")],
        committers: true,
        ..ShortlogOptions::default()
    };
    assert_eq!(shortlog(&git, &ranged).await.unwrap()[0].commits, 2);

    let found = cherry(&git, &revision("main"), &revision("side"), None)
        .await
        .unwrap();
    let summary: Vec<_> = found
        .iter()
        .map(|commit| (commit.subject.as_str(), commit.is_upstream))
        .collect();
    assert_eq!(summary, [("picked", true), ("only side", false)]);
    assert_eq!(found[0].oid, picked);
}

#[cfg(unix)]
#[tokio::test]
async fn signatures_of_every_kind() {
    use git_core::history::{CommitSignatureStatus, signatures};

    #[allow(clippy::disallowed_methods)] // Not git.
    fn keygen(path: &std::path::Path) -> bool {
        std::process::Command::new("ssh-keygen")
            .args(["-q", "-t", "ed25519", "-N", "", "-f"])
            .arg(path)
            .status()
            .is_ok_and(|status| status.success())
    }
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let unsigned = repo.commit_file("a", "1", "one");
    let key = sandbox.path().join("key");
    if !keygen(&key) {
        eprintln!("SKIPPED: ssh-keygen is not available");
        return;
    }
    let public = key.with_extension("pub");
    sandbox.set_global_config("gpg.format", "ssh");
    sandbox.set_global_config("user.signingKey", public.to_str().unwrap());
    repo.run(&["commit", "--quiet", "--allow-empty", "-S", "-m", "signed"]);
    let signed = repo.rev("HEAD");
    let git = repo.git().await;
    let revisions = [revision(&signed), revision(&unsigned)];

    let found = signatures(&git, &revisions).await.unwrap();
    assert_eq!(found[0].status, CommitSignatureStatus::CannotCheck);
    assert_eq!(found[1].status, CommitSignatureStatus::Unsigned);
    assert_eq!(found[1].oid, unsigned);

    let allowed = sandbox.path().join("allowed");
    let public_key = std::fs::read_to_string(&public).unwrap();
    std::fs::write(&allowed, format!("{USER_EMAIL} {public_key}")).unwrap();
    sandbox.set_global_config("gpg.ssh.allowedSignersFile", allowed.to_str().unwrap());
    let found = signatures(&git, &revisions).await.unwrap();
    assert_eq!(found[0].status, CommitSignatureStatus::Good);
    assert_eq!(found[0].signer.as_deref(), Some(USER_EMAIL));

    std::fs::write(&allowed, "").unwrap();
    let found = signatures(&git, &revisions[..1]).await.unwrap();
    assert_eq!(found[0].status, CommitSignatureStatus::GoodUntrusted);
    assert!(signatures(&git, &[]).await.unwrap().is_empty());
}
