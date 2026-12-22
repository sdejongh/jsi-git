#![allow(clippy::unwrap_used)]

use git_core::{
    replace::{create, delete, edit, graft, list},
    testkit::Sandbox,
    validate::Revision,
};

fn rev(name: &str) -> Revision {
    Revision::new(name).unwrap()
}

#[tokio::test]
async fn replace_graft_edit_and_delete() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    assert!(list(&git).await.unwrap().is_empty());
    let one = repo.commit_file("a", "1", "one");
    let two = repo.commit_file("a", "2", "two");
    let three = repo.commit_file("a", "3", "three");

    graft(&git, &rev(&three), &[rev(&one)], false)
        .await
        .unwrap();
    assert!(!repo.run(&["log", "--format=%s"]).contains("two"));
    assert!(graft(&git, &rev(&three), &[], false).await.is_err());
    graft(&git, &rev(&three), &[], true).await.unwrap();
    let replaced = list(&git).await.unwrap();
    assert_eq!(replaced.len(), 1);
    assert_eq!(replaced[0].original, three);
    assert_eq!(replaced[0].kind, "commit");
    delete(&git, &rev(&three)).await.unwrap();

    create(&git, &rev(&two), &rev(&one), false).await.unwrap();
    assert_eq!(list(&git).await.unwrap()[0].replacement, one);
    delete(&git, &rev(&two)).await.unwrap();

    let raw = repo.run(&["cat-file", "commit", &two]);
    let new = edit(
        &git,
        &rev(&two),
        raw.replace("two", "deux é").into_bytes(),
        false,
    )
    .await
    .unwrap();
    assert!(repo.run(&["log", "--format=%s"]).contains("deux é"));
    assert_eq!(list(&git).await.unwrap()[0].replacement, new);
    delete(&git, &rev(&two)).await.unwrap();
    assert!(
        edit(&git, &rev(&two), b"garbage".to_vec(), false)
            .await
            .is_err()
    );
    assert!(list(&git).await.unwrap().is_empty());
}
