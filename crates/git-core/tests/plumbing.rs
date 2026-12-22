#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind, RepoPath,
    plumbing::{
        ExpectedRef, ObjectContent, ObjectKind, RefPattern, SymbolicRefName, delete_ref,
        delete_symbolic_ref, evaluate, index_entries, migrate_ref_format, object, object_text,
        ref_format, refs, set_symbolic_ref, symbolic_ref, update_ref,
    },
    repo::RefFormat,
    testkit::Sandbox,
    validate::{FullRefName, Revision},
};

fn rev(name: &str) -> Revision {
    Revision::new(name).unwrap()
}

fn full(name: &str) -> FullRefName {
    FullRefName::new(name).unwrap()
}

#[tokio::test]
async fn inspect_objects() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo é");
    let git = repo.git().await;
    assert_eq!(
        object(&git, &rev("HEAD")).await.unwrap_err().kind,
        GitErrorKind::RevisionNotFound
    );
    repo.write("dossier é/un fichier", "text\n");
    repo.write("binary", [0, 1, 2]);
    let first = repo.commit_all("premier\n\nle corps é");
    repo.run(&["tag", "-a", "v1", "-m", "étiquette\n\nsuite"]);

    let ObjectContent::Commit {
        parents,
        author,
        message,
        is_signed,
        ..
    } = object(&git, &rev("HEAD")).await.unwrap().content
    else {
        panic!("not a commit");
    };
    assert!(parents.is_empty() && !is_signed);
    assert_eq!(author.unwrap().email, "test@example.com");
    assert_eq!(message, "premier\n\nle corps é\n");

    let tag = object(&git, &rev("v1")).await.unwrap();
    assert_eq!(tag.kind, ObjectKind::Tag);
    let ObjectContent::Tag {
        object: target,
        name,
        message,
        ..
    } = tag.content
    else {
        panic!("not a tag");
    };
    assert_eq!((target, name.as_str()), (first.clone(), "v1"));
    assert_eq!(message, "étiquette\n\nsuite\n");

    let ObjectContent::Tree { entries } = object(&git, &rev("HEAD^{tree}")).await.unwrap().content
    else {
        panic!("not a tree");
    };
    let names: Vec<_> = entries
        .iter()
        .map(|e| (e.name.as_str(), e.kind, e.size))
        .collect();
    assert_eq!(
        names,
        [
            ("binary", ObjectKind::Blob, Some(3)),
            ("dossier é", ObjectKind::Tree, None)
        ]
    );
    let blob = object(&git, &rev("HEAD:dossier é/un fichier"))
        .await
        .unwrap();
    assert_eq!(blob.size, 5);
    assert!(
        matches!(blob.content, ObjectContent::Blob { is_binary: false, ref text, .. } if text == "text\n")
    );
    let binary = object(&git, &rev("HEAD:binary")).await.unwrap();
    assert!(matches!(
        binary.content,
        ObjectContent::Blob {
            is_binary: true,
            ..
        }
    ));

    let found = evaluate(&git, &rev("main")).await.unwrap();
    assert_eq!(found.oid, first);
    assert_eq!(found.full_ref.as_deref(), Some("refs/heads/main"));
    assert!(first.starts_with(&found.short_oid));
    assert_eq!(evaluate(&git, &rev("HEAD~0")).await.unwrap().full_ref, None);
}

#[tokio::test]
async fn edit_refs() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    assert!(refs(&git, &[]).await.unwrap().is_empty());
    let head = SymbolicRefName::new("HEAD").unwrap();
    assert_eq!(
        symbolic_ref(&git, &head).await.unwrap().as_deref(),
        Some("refs/heads/main")
    );
    let one = repo.commit_file("a", "1", "one");
    let two = repo.commit_file("a", "2", "two");
    repo.run(&["update-ref", "refs/jsi-git/undo/1", "HEAD"]);
    repo.run(&["tag", "-a", "v1", "-m", "v"]);
    let name = full("refs/custom/é");

    update_ref(&git, &name, &rev(&one), &ExpectedRef::Absent, Some("made"))
        .await
        .unwrap();
    assert_eq!(
        update_ref(&git, &name, &rev(&two), &ExpectedRef::Absent, None)
            .await
            .unwrap_err()
            .kind,
        GitErrorKind::AlreadyExists
    );
    let stale = ExpectedRef::At { oid: rev(&two) };
    assert_eq!(
        update_ref(&git, &name, &rev(&two), &stale, None)
            .await
            .unwrap_err()
            .kind,
        GitErrorKind::StaleDiff
    );
    let fresh = ExpectedRef::At { oid: rev(&one) };
    update_ref(&git, &name, &rev(&two), &fresh, None)
        .await
        .unwrap();
    assert_eq!(repo.rev("refs/custom/é"), two);

    let all = refs(&git, &[]).await.unwrap();
    let names: Vec<_> = all.iter().map(|entry| entry.name.as_str()).collect();
    assert_eq!(names, ["refs/custom/é", "refs/heads/main", "refs/tags/v1"]);
    assert_eq!(all[2].peeled.as_ref(), Some(&two));
    let tags = refs(&git, &[RefPattern::new("refs/tags").unwrap()])
        .await
        .unwrap();
    assert_eq!(tags.len(), 1);

    assert!(delete_ref(&git, &name, Some(&rev(&one))).await.is_err());
    delete_ref(&git, &name, Some(&rev(&two))).await.unwrap();
    let reserved = full("refs/jsi-git/undo/1");
    assert!(delete_ref(&git, &reserved, None).await.is_err());
    assert!(
        update_ref(&git, &reserved, &rev(&one), &ExpectedRef::Any, None)
            .await
            .is_err()
    );

    let symbolic = SymbolicRefName::new("refs/custom/alias").unwrap();
    set_symbolic_ref(&git, &symbolic, &full("refs/heads/main"))
        .await
        .unwrap();
    assert_eq!(
        symbolic_ref(&git, &symbolic).await.unwrap().as_deref(),
        Some("refs/heads/main")
    );
    delete_symbolic_ref(&git, &symbolic).await.unwrap();
    assert!(delete_symbolic_ref(&git, &head).await.is_err());
    assert_eq!(repo.rev("main"), two);
}

#[tokio::test]
async fn index_entries_and_their_flags() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    assert!(index_entries(&git, &[]).await.unwrap().is_empty());
    repo.conflicting_merge();
    repo.write("assumed é", "x");
    repo.write("skipped", "x");
    repo.run(&["add", "assumed é", "skipped"]);
    repo.run(&["update-index", "--assume-unchanged", "assumed é"]);
    repo.run(&["update-index", "--skip-worktree", "skipped"]);
    repo.write("intended", "x");
    repo.run(&["add", "--intent-to-add", "intended"]);
    let entries = index_entries(&git, &[]).await.unwrap();
    let find = |name: &str| {
        entries
            .iter()
            .find(|entry| entry.path.display() == name)
            .unwrap()
    };
    assert!(find("assumed é").assume_unchanged && !find("assumed é").skip_worktree);
    assert!(find("skipped").skip_worktree && !find("skipped").assume_unchanged);
    assert!(find("intended").intent_to_add);
    assert!(!find("skipped").intent_to_add);
    let stages: Vec<u8> = entries
        .iter()
        .filter(|entry| entry.path.display() == "file.txt")
        .map(|entry| entry.stage)
        .collect();
    assert_eq!(stages, [1, 2, 3]);
    let one = index_entries(&git, &[RepoPath::try_from("skipped").unwrap()])
        .await
        .unwrap();
    assert_eq!(one.len(), 1);
}

#[tokio::test]
async fn migrate_to_reftable_and_back() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let commit = repo.commit_file("a", "1", "one");
    repo.run(&["update-ref", "refs/jsi-git/undo/1", "HEAD"]);
    for content in ["2", "3"] {
        repo.write("a", content);
        repo.run(&["stash", "push", "--quiet"]);
    }
    let git = repo.git().await;
    assert_eq!(ref_format(&git).await.unwrap(), RefFormat::Files);
    match migrate_ref_format(&git, RefFormat::Reftable, true).await {
        Err(error) if error.is(GitErrorKind::Unsupported) => {
            eprintln!("skipped: {error}");
            return;
        }
        result => result.unwrap(),
    };
    assert_eq!(ref_format(&git).await.unwrap(), RefFormat::Files);
    migrate_ref_format(&git, RefFormat::Reftable, false)
        .await
        .unwrap();
    assert_eq!(ref_format(&git).await.unwrap(), RefFormat::Reftable);
    assert_eq!(repo.rev("refs/jsi-git/undo/1"), commit);
    assert_eq!(repo.run(&["stash", "list"]).lines().count(), 2);
    migrate_ref_format(&git, RefFormat::Files, false)
        .await
        .unwrap();
    assert_eq!(repo.rev("main"), commit);
}

#[tokio::test]
async fn text_of_objects() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    repo.commit_file("a", "un é\r\n", "one");
    repo.write("binary", [0xff, 0xfe, 0]);
    repo.run(&["add", "."]);
    assert_eq!(object_text(&git, &rev("HEAD:a")).await.unwrap(), "un é\r\n");
    assert_eq!(
        object_text(&git, &rev("HEAD")).await.unwrap(),
        repo.run(&["cat-file", "commit", "HEAD"])
    );
    assert!(object_text(&git, &rev("HEAD^{tree}")).await.is_err());
    assert!(object_text(&git, &rev(":binary")).await.is_err());
}
