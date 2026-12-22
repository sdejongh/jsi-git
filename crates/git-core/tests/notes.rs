#![allow(clippy::unwrap_used)]

use git_core::{
    notes::{
        NotesMergeStrategy, NotesRef, abort_merge, append, commit_merge, copy, list, merge,
        merge_conflicts, namespaces, prune, remove, resolve_conflict, set, show,
    },
    testkit::Sandbox,
    validate::Revision,
};

fn rev(name: &str) -> Revision {
    Revision::new(name).unwrap()
}

#[tokio::test]
async fn add_edit_copy_remove() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo é");
    let git = repo.git().await;
    assert!(list(&git, None).await.unwrap().is_empty());
    assert!(namespaces(&git).await.unwrap().refs.is_empty());
    let first = repo.commit_file("a", "1", "one");
    repo.commit_file("a", "2", "two");
    let head = rev("HEAD");
    assert_eq!(show(&git, None, &head).await.unwrap(), None);
    set(&git, None, &head, "-première\n\nligne").await.unwrap();
    set(&git, None, &head, "-seconde\n\nligne").await.unwrap();
    append(&git, None, &head, "more").await.unwrap();
    assert_eq!(
        show(&git, None, &head).await.unwrap().unwrap(),
        "-seconde\n\nligne\n\nmore\n"
    );
    copy(&git, None, &head, &rev(&first), false).await.unwrap();
    assert_eq!(list(&git, None).await.unwrap().len(), 2);
    let review = NotesRef::new("refs/notes/review").unwrap();
    set(&git, Some(&review), &head, "ok").await.unwrap();
    let spaces = namespaces(&git).await.unwrap();
    assert_eq!(spaces.default_ref, "refs/notes/commits");
    assert_eq!(spaces.refs, ["refs/notes/commits", "refs/notes/review"]);
    set(&git, None, &head, "  ").await.unwrap();
    remove(&git, None, &head).await.unwrap();
    assert_eq!(list(&git, None).await.unwrap().len(), 1);
    prune(&git, None).await.unwrap();
    assert!(NotesRef::new("refs/heads/main").is_err());
}

#[tokio::test]
async fn merging_namespaces() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let commit = repo.commit_file("a", "1", "one");
    let git = repo.git().await;
    let ours = NotesRef::new("refs/notes/ours").unwrap();
    let theirs = NotesRef::new("refs/notes/theirs").unwrap();
    let head = rev(&commit);
    set(&git, Some(&ours), &head, "ours").await.unwrap();
    set(&git, Some(&theirs), &head, "theirs").await.unwrap();

    let conflicts = merge(&git, Some(&ours), &theirs, NotesMergeStrategy::Manual)
        .await
        .unwrap();
    assert_eq!(conflicts.len(), 1);
    assert_eq!(conflicts[0].object, commit);
    assert!(conflicts[0].content.contains("<<<<<<<"));
    abort_merge(&git).await.unwrap();
    assert!(merge_conflicts(&git).await.unwrap().is_empty());

    merge(&git, Some(&ours), &theirs, NotesMergeStrategy::Manual)
        .await
        .unwrap();
    assert!(resolve_conflict(&git, &rev("HEAD"), "x").await.is_err());
    resolve_conflict(&git, &head, "both\n").await.unwrap();
    commit_merge(&git).await.unwrap();
    assert_eq!(
        show(&git, Some(&ours), &head).await.unwrap().unwrap(),
        "both\n"
    );

    set(&git, Some(&theirs), &head, "theirs again")
        .await
        .unwrap();
    let conflicts = merge(&git, Some(&ours), &theirs, NotesMergeStrategy::Theirs)
        .await
        .unwrap();
    assert!(conflicts.is_empty());
}
