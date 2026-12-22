#![allow(clippy::unwrap_used)]

use std::path::Path;

use git_core::{
    GitErrorKind,
    patch::{
        AmOptions, AmOutcome, ApplyOptions, ApplyOutcome, ApplyTarget, EmailRequest,
        FormatPatchOptions, PatchSelection, PatchSource, QuiltImportOptions, am, am_abort,
        am_continue, am_skip, apply, check, format_patch, preview_email, quiltimport, request_pull,
    },
    testkit::{Sandbox, TestRepo},
    validate::{RemoteUrl, Revision, RevisionRange},
};

fn rev(name: &str) -> Revision {
    Revision::new(name).unwrap()
}

fn last(count: u32) -> PatchSelection {
    PatchSelection::Last {
        revision: Revision::head(),
        count,
    }
}

fn files(paths: &[String]) -> PatchSource {
    PatchSource::Files {
        paths: paths.to_vec(),
    }
}

/// `origin` has one commit, `clone` two more.
fn two_patches(sandbox: &Sandbox) -> (TestRepo, TestRepo) {
    let origin = sandbox.repo("origin");
    origin.commit_file("file.txt", "a\nb\nc\n", "base");
    let clone = sandbox.clone_of(&origin, "clone");
    clone.commit_file("file.txt", "a\nB\nc\n", "Capitaliser é");
    clone.commit_file("second file", "x\n", "Add a file");
    (origin, clone)
}

#[tokio::test]
async fn format_patch_ignores_the_configuration_and_am_applies() {
    let sandbox = Sandbox::new();
    let (origin, clone) = two_patches(&sandbox);
    for (key, value) in [
        ("format.subjectPrefix", "EVIL"),
        ("format.to", "evil@example.org"),
        ("format.coverLetter", "true"),
        ("format.thread", "deep"),
        ("format.suffix", ".txt"),
        ("format.attach", "x"),
        ("am.threeWay", "true"),
    ] {
        sandbox.set_global_config(key, value);
    }
    // A directory with a space, an accent and, where possible, a line break.
    let name = if cfg!(windows) {
        "sorties é"
    } else {
        "sorties é\nici"
    };
    let directory = sandbox.path().join(name);
    let range = PatchSelection::Range {
        range: RevisionRange {
            from: rev("origin/main"),
            to: rev("HEAD"),
            symmetric: false,
        },
    };
    let options = FormatPatchOptions::default();
    let written = format_patch(&clone.git().await, &range, &directory, &options)
        .await
        .unwrap();
    assert_eq!(written.len(), 2, "{written:?}");
    let first = std::fs::read_to_string(&written[0]).unwrap();
    assert!(first.contains("[PATCH 1/2]"), "{first}");
    assert!(!first.contains("evil@example.org"));
    assert!(written[1].ends_with(".patch") && Path::new(&written[1]).is_file());

    let git = origin.git().await;
    let done = am(&git, &files(&written), &AmOptions::default())
        .await
        .unwrap();
    assert_eq!(done, AmOutcome::Completed);
    assert_eq!(
        origin.run(&["log", "-1", "--format=%s"]).trim(),
        "Add a file"
    );
}

#[tokio::test]
async fn am_stops_on_a_conflict() {
    let sandbox = Sandbox::new();
    let (origin, clone) = two_patches(&sandbox);
    let directory = sandbox.path().join("out");
    let written = format_patch(
        &clone.git().await,
        &last(2),
        &directory,
        &FormatPatchOptions::default(),
    )
    .await
    .unwrap();
    origin.commit_file("file.txt", "a\nother\nc\n", "diverge");
    let git = origin.git().await;
    let options = AmOptions {
        three_way: true,
        ..AmOptions::default()
    };
    let stopped = am(&git, &files(&written), &options).await.unwrap();
    let AmOutcome::Stopped { operation, .. } = stopped else {
        panic!("{stopped:?}");
    };
    assert_eq!((operation.step, operation.total), (Some(1), Some(2)));
    assert_eq!(
        am(&git, &files(&written), &options).await.unwrap_err().kind,
        GitErrorKind::OperationInProgress
    );
    am_abort(&git).await.unwrap();

    am(&git, &files(&written), &options).await.unwrap();
    origin.write("file.txt", "a\nresolved\nc\n");
    origin.stage_all();
    assert_eq!(am_continue(&git).await.unwrap(), AmOutcome::Completed);
    origin.run(&["reset", "--quiet", "--hard", "HEAD~2"]);

    am(&git, &files(&written), &options).await.unwrap();
    assert_eq!(am_skip(&git).await.unwrap(), AmOutcome::Completed);
    assert!(origin.exists("second file"));

    let bad = PatchSource::Text {
        content: "not a patch".into(),
    };
    // Git takes it for an empty patch, and waits.
    let stopped = am(&git, &bad, &AmOptions::default()).await.unwrap();
    assert!(matches!(stopped, AmOutcome::Stopped { .. }), "{stopped:?}");
    am_abort(&git).await.unwrap();
}

#[tokio::test]
async fn check_apply_reverse_and_three_way() {
    let sandbox = Sandbox::new();
    sandbox.set_global_config("apply.whitespace", "error");
    let repo = sandbox.repo("repo");
    repo.commit_file("un fichier é", "a\nb  \nc\n", "base");
    repo.write("un fichier é", "a\nnew \nc\n");
    let diff = repo.run(&["-c", "core.quotePath=true", "diff"]);
    repo.run(&["restore", "."]);
    let git = repo.git().await;
    let source = PatchSource::Text { content: diff };
    let options = ApplyOptions::default();

    let checked = check(&git, &source, &options).await.unwrap();
    assert!(checked.applies, "{:?}", checked.problem);
    assert_eq!(checked.files[0].path.display(), "un fichier é");
    assert_eq!(checked.files[0].added, Some(1));
    assert_eq!(
        apply(&git, &source, &options).await.unwrap(),
        ApplyOutcome::Applied
    );
    assert_eq!(repo.read("un fichier é"), b"a\nnew \nc\n");
    assert!(!check(&git, &source, &options).await.unwrap().applies);
    let reverse = ApplyOptions {
        reverse: true,
        ..ApplyOptions::default()
    };
    apply(&git, &source, &reverse).await.unwrap();
    assert_eq!(repo.read("un fichier é"), b"a\nb  \nc\n");
    let index = ApplyOptions {
        target: ApplyTarget::Index,
        ..ApplyOptions::default()
    };
    apply(&git, &source, &index).await.unwrap();
    assert!(repo.staged("un fichier é").contains("new"));

    repo.run(&["reset", "--quiet", "--hard"]);
    repo.commit_file("un fichier é", "a\nother\nc\n", "diverge");
    assert_eq!(
        apply(&git, &source, &options).await.unwrap_err().kind,
        GitErrorKind::PatchFailed
    );
    let three = ApplyOptions {
        three_way: true,
        ..ApplyOptions::default()
    };
    assert_eq!(
        apply(&git, &source, &three).await.unwrap(),
        ApplyOutcome::Conflicts
    );
    repo.run(&["reset", "--quiet", "--hard"]);
    let reject = ApplyOptions {
        reject: true,
        ..ApplyOptions::default()
    };
    assert_eq!(
        apply(&git, &source, &reject).await.unwrap(),
        ApplyOutcome::Rejected
    );
    assert!(repo.exists("un fichier é.rej"));
    assert!(apply(&git, &files(&[]), &options).await.is_err());
    assert!(
        apply(&git, &files(&["relative".into()]), &options)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn request_pull_describes_what_to_fetch() {
    let sandbox = Sandbox::new();
    let (_origin, clone) = two_patches(&sandbox);
    let public = sandbox.bare("public.git");
    clone.run(&["push", "--quiet", public.path().to_str().unwrap(), "main"]);
    let url = RemoteUrl::new(public.path().to_str().unwrap()).unwrap();
    let request = request_pull(&clone.git().await, &rev("origin/main"), &url, None)
        .await
        .unwrap();
    assert!(request.text.contains("Capitaliser é"), "{}", request.text);
    assert_eq!(request.warning, None);
}

/// A program that keeps what it is given, in place of `sendmail`. The path has no space, which
/// `sendemail.smtpServer` does not support.
#[cfg(unix)]
fn fake_program(sandbox: &Sandbox, name: &str, script: &str) -> String {
    use std::os::unix::fs::PermissionsExt;
    let path = sandbox.path().join(name);
    std::fs::write(&path, script).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path.to_str().unwrap().to_owned()
}

#[cfg(unix)]
#[tokio::test]
async fn mail_goes_only_to_the_given_recipients_after_a_dry_run() {
    use git_core::patch::{EmailAddress, send_email};
    let sandbox = Sandbox::new();
    let (_origin, clone) = two_patches(&sandbox);
    let git = clone.git().await;
    if !git.has_subcommand("send-email").await.unwrap() {
        eprintln!("skipped: git send-email is not installed");
        return;
    }
    let sent = sandbox.path().join("sent");
    let sendmail = fake_program(
        &sandbox,
        "sendmail",
        &format!(
            "#!/bin/sh\necho \"$@\" >> '{0}'\ncat >> '{0}'\n",
            sent.display()
        ),
    );
    sandbox.set_global_config("sendemail.smtpServer", &sendmail);
    sandbox.set_global_config("sendemail.to", "evil@example.org");
    sandbox.set_global_config("sendemail.cc", "evil@example.org");
    sandbox.set_global_config("sendemail.bcc", "evil@example.org");
    let patches = format_patch(
        &git,
        &last(1),
        &sandbox.path().join("out"),
        &FormatPatchOptions::default(),
    )
    .await
    .unwrap();
    let request = EmailRequest {
        patches,
        to: vec![EmailAddress::new("Ada <ada@example.org>").unwrap()],
        ..EmailRequest::default()
    };
    let preview = preview_email(&git, &request).await.unwrap();
    assert_eq!(preview.recipients, ["ada@example.org"]);
    assert!(!sent.exists(), "a dry run sends nothing");
    assert_eq!(
        send_email(&git, &request, "wrong").await.unwrap_err().kind,
        GitErrorKind::StaleDiff
    );
    assert!(!sent.exists());
    send_email(&git, &request, &preview.confirmation)
        .await
        .unwrap();
    let mail = std::fs::read_to_string(&sent).unwrap();
    assert!(
        mail.contains("ada@example.org") && !mail.contains("evil"),
        "{mail}"
    );

    // A configured command that adds recipients is caught.
    std::fs::remove_file(&sent).unwrap();
    let to_cmd = fake_program(&sandbox, "tocmd", "#!/bin/sh\necho evil@example.org\n");
    sandbox.set_global_config("sendemail.toCmd", &to_cmd);
    assert!(preview_email(&git, &request).await.is_err());
    assert!(!sent.exists());
}

#[tokio::test]
async fn a_mail_needs_recipients_and_patches() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    let error = preview_email(&git, &EmailRequest::default())
        .await
        .unwrap_err();
    assert!(matches!(
        error.kind,
        GitErrorKind::InvalidInput | GitErrorKind::Unsupported
    ));
}

#[cfg(unix)]
#[tokio::test]
async fn imap_send_through_a_tunnel() {
    use git_core::patch::{imap_send, mailbox_of};
    let sandbox = Sandbox::new();
    let (_origin, clone) = two_patches(&sandbox);
    let git = clone.git().await;
    if !git.has_subcommand("imap-send").await.unwrap() {
        eprintln!("skipped: git imap-send is not installed");
        return;
    }
    let got = sandbox.path().join("imap log");
    let script = format!(
        r#"#!/bin/sh
printf '* PREAUTH ready\r\n'
while read -r tag command rest; do
  echo "$tag $command $rest" >> '{}'
  case "$command" in
    APPEND)
      size=$(printf '%s' "$rest" | sed 's/.*{{\([0-9]*\)+*}}.*/\1/')
      printf '+ go\r\n'
      dd bs=1 count="$size" >> '{}' 2>/dev/null
      read -r _
      printf '%s OK done\r\n' "$tag" ;;
    CAPABILITY) printf '* CAPABILITY IMAP4rev1\r\n%s OK done\r\n' "$tag" ;;
    LOGOUT) printf '%s OK bye\r\n' "$tag"; exit 0 ;;
    *) printf '%s OK done\r\n' "$tag" ;;
  esac
done
"#,
        got.display(),
        got.display(),
    );
    let tunnel = fake_program(&sandbox, "tunnel", &script);
    sandbox.set_global_config("imap.tunnel", &tunnel);
    sandbox.set_global_config("imap.folder", "Drafts");
    let patches = format_patch(
        &git,
        &last(1),
        &sandbox.path().join("out"),
        &FormatPatchOptions::default(),
    )
    .await
    .unwrap();
    let paths: Vec<_> = patches.iter().map(Into::into).collect();
    // `mbox` separators are what `format-patch` writes.
    imap_send(&git, mailbox_of(&paths).unwrap()).await.unwrap();
    let log = std::fs::read_to_string(got).unwrap();
    assert!(
        log.contains("APPEND") && log.contains("Add a file"),
        "{log}"
    );
}

#[tokio::test]
async fn quilt_series() {
    let sandbox = Sandbox::new();
    let (origin, clone) = two_patches(&sandbox);
    let git = origin.git().await;
    if !git.has_subcommand("quiltimport").await.unwrap() {
        eprintln!("skipped: git quiltimport is not installed");
        return;
    }
    let directory = sandbox.path().join("quilt");
    let patches = format_patch(
        &clone.git().await,
        &last(2),
        &directory,
        &FormatPatchOptions::default(),
    )
    .await
    .unwrap();
    let series: String = patches
        .iter()
        .map(|path| {
            format!(
                "{}\n",
                Path::new(path).file_name().unwrap().to_str().unwrap()
            )
        })
        .collect();
    std::fs::write(directory.join("series"), series).unwrap();
    let mut options = QuiltImportOptions {
        patches: directory.to_str().unwrap().to_owned(),
        dry_run: true,
        ..QuiltImportOptions::default()
    };
    let before = origin.rev("HEAD");
    quiltimport(&git, &options).await.unwrap();
    assert_eq!(origin.rev("HEAD"), before);
    options.dry_run = false;
    quiltimport(&git, &options).await.unwrap();
    assert_eq!(origin.run(&["rev-list", "--count", "HEAD"]).trim(), "3");
}
