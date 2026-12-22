#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind, RepoPath,
    commit::{
        CommitContent, CommitDate, CommitIdentity, CommitOptions, FixupKind, MessageCleanup,
        MessageSource, Signing, SigningFormat, SigningProblem, commit, fixup, message_template,
        prepared_message, recent_messages, signing_config,
    },
    log::Trailer,
    rebase::{RebaseOptions, RebaseTarget, rebase},
    testkit::{Sandbox, TestRepo},
    validate::Revision,
};

fn message(text: &str) -> CommitOptions {
    CommitOptions {
        message: Some(text.to_owned()),
        ..CommitOptions::default()
    }
}

fn path(path: &str) -> RepoPath {
    RepoPath::try_from(path).unwrap()
}

fn status(repo: &TestRepo) -> String {
    repo.run(&["-c", "core.quotePath=false", "status", "--porcelain"])
}

/// Settings of the user that must not change what is committed.
fn hostile(sandbox: &Sandbox) {
    for (key, value) in [
        ("commit.cleanup", "strip"),
        ("commit.verbose", "true"),
        ("commit.status", "true"),
        ("core.commentChar", ";"),
        ("core.editor", "false"),
        ("trailer.ifexists", "doNothing"),
        ("trailer.separators", "="),
        ("i18n.commitEncoding", "ISO-8859-1"),
        ("status.short", "true"),
        ("color.ui", "always"),
    ] {
        sandbox.set_global_config(key, value);
    }
}

#[tokio::test]
async fn first_commit_with_an_unusual_message() {
    let sandbox = Sandbox::new();
    hostile(&sandbox);
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    repo.write("a", "1");
    repo.stage_all();
    let text = "-é \"q\" 'q' $HOME `x`  \n\n\n#12 kept\n; kept\n--amend\n\n";
    let done = commit(&git, &message(text)).await.unwrap();
    assert_eq!(done.oid, repo.rev("HEAD"));
    assert_eq!(done.output, "");
    assert_eq!(
        repo.message("HEAD"),
        "-é \"q\" 'q' $HOME `x`\n\n#12 kept\n; kept\n--amend"
    );
    // Stored in UTF-8, whatever the configuration says.
    assert!(
        !repo
            .run(&["cat-file", "commit", "HEAD"])
            .contains("encoding")
    );

    let options = CommitOptions {
        cleanup: MessageCleanup::Comments,
        allow_empty: true,
        ..message("a\n; removed\n#kept\n")
    };
    commit(&git, &options).await.unwrap();
    assert_eq!(repo.message("HEAD"), "a\n#kept");
}

#[tokio::test]
async fn refusals_are_explained() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    let error = commit(&git, &message("x")).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::NothingToCommit);
    let amend = CommitOptions {
        amend: true,
        ..message("x")
    };
    let error = commit(&git, &amend).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::NothingToCommit);

    repo.commit_file("a", "1", "one");
    repo.write("a", "2");
    let error = commit(&git, &message("x")).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::NothingToCommit);
    repo.stage_all();
    for bad in ["", " \n", "a\0b"] {
        let error = commit(&git, &message(bad)).await.unwrap_err();
        assert_eq!(error.kind, GitErrorKind::InvalidInput, "{bad:?}");
    }
    let error = commit(&git, &CommitOptions::default()).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::InvalidInput);
    let comments_only = CommitOptions {
        cleanup: MessageCleanup::Comments,
        ..message("# x")
    };
    let error = commit(&git, &comments_only).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::InvalidInput);

    // Amending into nothing
    repo.commit("two");
    repo.write("a", "1");
    repo.stage_all();
    let error = commit(&git, &amend).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::NothingToCommit);

    repo.run(&["config", "user.useConfigOnly", "true"]);
    repo.run(&["config", "--global", "--unset", "user.email"]);
    repo.write("a", "3");
    repo.stage_all();
    let error = commit(&git, &message("x")).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::IdentityMissing);
}

#[tokio::test]
async fn what_is_committed() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "one");
    let odd = if cfg!(windows) { "é b" } else { "é\n* b" };
    repo.commit_file(odd, "1", "two");
    let git = repo.git().await;
    for name in ["a", odd] {
        repo.write(name, "2");
    }
    repo.write("new", "x");
    repo.run(&["add", "a"]);

    let with = |content| CommitOptions {
        content,
        ..message("x\n\nbody")
    };
    let paths = CommitContent::Paths {
        paths: vec![path(odd)],
    };
    commit(&git, &with(paths)).await.unwrap();
    assert_eq!(repo.message("HEAD"), "x\n\nbody");
    assert_eq!(status(&repo), "M  a\n?? new\n");

    let amend = CommitOptions {
        amend: true,
        ..with(CommitContent::Nothing)
    };
    commit(&git, &amend).await.unwrap();
    assert_eq!(status(&repo), "M  a\n?? new\n");

    repo.write("a", "3");
    commit(&git, &with(CommitContent::AllTracked))
        .await
        .unwrap();
    assert_eq!(status(&repo), "?? new\n");
    let none = CommitContent::Paths { paths: Vec::new() };
    assert!(commit(&git, &with(none)).await.is_err());
}

#[tokio::test]
async fn people_dates_and_trailers() {
    let sandbox = Sandbox::new();
    hostile(&sandbox);
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    let person = |name: &str, email: &str| CommitIdentity {
        name: name.to_owned(),
        email: email.to_owned(),
    };
    let options = CommitOptions {
        allow_empty: true,
        signoff: true,
        author: Some(person("Zoé \"Z\" O'Neil", "z@x")),
        author_date: Some(CommitDate {
            time: 5,
            utc_offset: -210,
        }),
        committer_date: Some(CommitDate {
            time: 1_000_000_000,
            utc_offset: 60,
        }),
        co_authors: vec![person("Élise", "e@x"), person("Bob", "b@x")],
        trailers: vec![Trailer {
            key: "Refs".to_owned(),
            value: "#12, $x".to_owned(),
        }],
        ..message("subject")
    };
    commit(&git, &options).await.unwrap();
    assert_eq!(
        repo.message("HEAD"),
        "subject\n\nSigned-off-by: Test User <test@example.com>\n\
         Co-authored-by: Élise <e@x>\nCo-authored-by: Bob <b@x>\nRefs: #12, $x"
    );
    let format = "--format=%an <%ae> %ad|%cd";
    assert_eq!(
        repo.run(&["log", "-1", "--encoding=UTF-8", "--date=raw", format]),
        "Zoé \"Z\" O'Neil <z@x> 5 -0330|1000000000 +0100\n"
    );

    // Amending keeps the author and the message, comments included, unless told otherwise.
    commit(
        &git,
        &CommitOptions {
            allow_empty: true,
            ..message("s\n\n#1\n;2")
        },
    )
    .await
    .unwrap();
    let amend = CommitOptions {
        amend: true,
        allow_empty: true,
        co_authors: vec![person("Bob", "b@x")],
        ..CommitOptions::default()
    };
    commit(&git, &amend).await.unwrap();
    assert_eq!(
        repo.message("HEAD"),
        "s\n\n#1\n;2\n\nCo-authored-by: Bob <b@x>"
    );

    for (key, value) in [("a b", "x"), ("-a", "x"), ("A", "x\ny"), ("A", " ")] {
        let options = CommitOptions {
            trailers: vec![Trailer {
                key: key.to_owned(),
                value: value.to_owned(),
            }],
            ..amend.clone()
        };
        let error = commit(&git, &options).await.unwrap_err();
        assert_eq!(error.kind, GitErrorKind::InvalidInput);
    }
    for name in ["", "a <b", "a\nb"] {
        let options = CommitOptions {
            author: Some(person(name, "x")),
            ..amend.clone()
        };
        assert!(commit(&git, &options).await.is_err());
    }
}

#[tokio::test]
async fn hooks_are_heard() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    repo.write("a", "1");
    repo.stage_all();
    repo.hook(
        "pre-commit",
        "echo checked\necho 'fatal: Connection refused' >&2\nexit 1",
    );
    let error = commit(&git, &message("x")).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::HookFailed);
    assert!(error.stderr.contains("checked"), "{error:?}");
    let bypass = CommitOptions {
        no_verify: true,
        ..message("x")
    };
    commit(&git, &bypass).await.unwrap();

    repo.hook("pre-commit", "echo all good");
    repo.write("a", "2");
    repo.stage_all();
    let done = commit(&git, &message("y")).await.unwrap();
    assert_eq!(done.output, "all good");
    repo.hook("commit-msg", "echo 'changed by the hook' >\"$1\"");
    repo.write("a", "3");
    repo.stage_all();
    commit(&git, &message("z")).await.unwrap();
    assert_eq!(repo.message("HEAD"), "changed by the hook");
}

#[tokio::test]
async fn corrections_of_older_commits() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.commit_file("a", "1", "base");
    let target = repo.commit_file("a", "2", "Fix é\n\nbody");
    repo.commit_file("b", "1", "last");
    let git = repo.git().await;
    let target = Revision::new(target).unwrap();
    let none = CommitOptions::default();

    repo.write("a", "3");
    repo.stage_all();
    fixup(&git, &target, &FixupKind::Fixup, &none)
        .await
        .unwrap();
    assert_eq!(repo.message("HEAD"), "fixup! Fix é");
    repo.write("a", "4");
    repo.stage_all();
    fixup(&git, &target, &FixupKind::Squash, &message("more\n# x"))
        .await
        .unwrap();
    assert_eq!(repo.message("HEAD"), "squash! Fix é\n\nmore\n# x");
    repo.write("a", "5");
    repo.stage_all();
    let reword = FixupKind::Reword {
        message: "New\n\nbody".to_owned(),
    };
    fixup(&git, &target, &reword, &none).await.unwrap();
    assert_eq!(repo.message("HEAD"), "amend! Fix é\n\nNew\n\nbody");
    assert_eq!(status(&repo), "M  a\n");
    let amend = FixupKind::Amend {
        message: "Newer".to_owned(),
    };
    fixup(&git, &target, &amend, &none).await.unwrap();
    assert_eq!(status(&repo), "");
    let empty = FixupKind::Amend {
        message: " ".to_owned(),
    };
    assert!(fixup(&git, &target, &empty, &none).await.is_err());

    let target = RebaseTarget {
        upstream: Some(Revision::new("HEAD~6").unwrap()),
        ..RebaseTarget::default()
    };
    let options = RebaseOptions {
        autosquash: Some(true),
        ..RebaseOptions::default()
    };
    rebase(&git, &target, &options).await.unwrap();
    assert_eq!(repo.subjects("HEAD"), ["base", "Newer", "last"]);
    assert_eq!(repo.run(&["show", "HEAD~1:a"]), "5");
}

#[tokio::test]
async fn message_of_a_merge_in_progress() {
    let sandbox = Sandbox::new();
    hostile(&sandbox);
    let repo = sandbox.repo("repo");
    assert_eq!(prepared_message(&repo.git().await).await.unwrap(), None);
    repo.conflicting_merge();
    let git = repo.git().await;
    let error = commit(&git, &message("x")).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::UnmergedFiles);

    let prepared = prepared_message(&git).await.unwrap().unwrap();
    assert_eq!(prepared.message, "Merge branch 'theirs'");
    assert_eq!(prepared.source, MessageSource::Merge);
    repo.write("file.txt", "both\n");
    repo.stage_all();
    let paths = CommitOptions {
        content: CommitContent::Paths {
            paths: vec![path("file.txt")],
        },
        ..message("x")
    };
    let error = commit(&git, &paths).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::OperationInProgress);
    commit(&git, &CommitOptions::default()).await.unwrap();
    assert_eq!(repo.message("HEAD"), "Merge branch 'theirs'");
    assert_eq!(
        repo.run(&["rev-list", "--merges", "--count", "HEAD"]),
        "1\n"
    );
}

#[tokio::test]
async fn messages_to_reuse() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    assert!(recent_messages(&git, 5, false).await.unwrap().is_empty());
    repo.commit("one\n\nbody é");
    repo.commit("two");
    repo.commit("two");
    repo.run(&[
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "his",
        "--author=B <b@x>",
    ]);
    assert_eq!(
        recent_messages(&git, 10, false).await.unwrap(),
        ["his", "two", "one\n\nbody é"]
    );
    assert_eq!(
        recent_messages(&git, 10, true).await.unwrap(),
        ["two", "one\n\nbody é"]
    );

    assert_eq!(message_template(&git).await.unwrap(), None);
    repo.run(&["config", "commit.template", "missing"]);
    assert_eq!(message_template(&git).await.unwrap(), None);
    repo.write("my template", "Why:\n% help\n");
    repo.run(&["config", "commit.template", "my template"]);
    repo.run(&["config", "core.commentChar", "%"]);
    let template = message_template(&git).await.unwrap().unwrap();
    assert_eq!(template.text, "Why:\n% help\n");
    assert_eq!(template.comment_prefix, "%");
}

#[tokio::test]
async fn signing() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    let config = signing_config(&git).await.unwrap();
    assert!(!config.signs_commits && !config.signs_tags);
    assert_eq!(config.format, SigningFormat::OpenPgp);
    assert_eq!((config.key, config.problem), (None, None));

    repo.run(&["config", "commit.gpgSign", "yes"]);
    repo.run(&["config", "gpg.format", "ssh"]);
    let config = signing_config(&git).await.unwrap();
    assert!(config.signs_commits);
    assert_eq!(config.format, SigningFormat::Ssh);
    assert_eq!(config.problem, Some(SigningProblem::KeyMissing));
    repo.run(&["config", "user.signingKey", "~/key.pub"]);
    let config = signing_config(&git).await.unwrap();
    assert_eq!(config.key.as_deref(), Some("~/key.pub"));
    assert_eq!(config.problem, Some(SigningProblem::KeyFileNotFound));

    let options = CommitOptions {
        allow_empty: true,
        ..message("x")
    };
    let error = commit(&git, &options).await.unwrap_err();
    assert_eq!(error.kind, GitErrorKind::SigningFailed, "{error:?}");
    let unsigned = CommitOptions {
        signing: Signing::Never,
        ..options.clone()
    };
    commit(&git, &unsigned).await.unwrap();
}

/// Signs for real, with a key made for the test. Skipped without OpenSSH.
#[tokio::test]
#[allow(clippy::disallowed_methods)] // To make the key.
async fn signing_with_ssh() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let key = sandbox.home().join("signing key");
    let made = std::process::Command::new("ssh-keygen")
        .args(["-q", "-t", "ed25519", "-N", "", "-f"])
        .arg(&key)
        .status();
    if !made.is_ok_and(|status| status.success()) {
        eprintln!("skipped: no ssh-keygen");
        return;
    }
    repo.run(&["config", "gpg.format", "ssh"]);
    repo.run(&["config", "user.signingKey", "~/signing key.pub"]);
    let git = repo.git().await;
    assert_eq!(signing_config(&git).await.unwrap().problem, None);
    let options = CommitOptions {
        allow_empty: true,
        signing: Signing::Always { key: None },
        ..message("x")
    };
    commit(&git, &options).await.unwrap();
    assert!(
        repo.run(&["cat-file", "commit", "HEAD"])
            .contains("SSH SIGNATURE")
    );
}
