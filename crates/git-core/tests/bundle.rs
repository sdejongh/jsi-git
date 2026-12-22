#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind,
    bundle::{BundleContent, BundleRefspec, create, fetch, verify},
    testkit::Sandbox,
    validate::{FullRefName, Revision},
};

#[tokio::test]
async fn create_verify_and_fetch() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo é");
    let git = repo.git().await;
    let file = sandbox.path().join("un paquet.bundle");
    let all = BundleContent {
        all: true,
        ..BundleContent::default()
    };
    // Git refuses to create an empty bundle.
    assert!(create(&git, &file, &all).await.is_err());
    assert!(
        create(&git, &file, &BundleContent::default())
            .await
            .is_err()
    );

    let one = repo.commit_file("a", "1", "one");
    repo.commit_file("a", "2", "two");
    repo.run(&["update-ref", "refs/jsi-git/undo/1", "HEAD"]);
    // With somewhere to report progress, which adds an option.
    create(&git.with_progress(|_| {}), &file, &all)
        .await
        .unwrap();
    let info = verify(&git, &file).await.unwrap();
    assert!(info.is_usable && info.prerequisites.is_empty());
    let names: Vec<_> = info.heads.iter().map(|head| head.name.as_str()).collect();
    assert_eq!(names, ["refs/heads/main", "HEAD"]);

    let part = sandbox.path().join("part.bundle");
    let content = BundleContent {
        include: vec![Revision::new("main").unwrap()],
        exclude: vec![Revision::new(one.clone()).unwrap()],
        ..BundleContent::default()
    };
    create(&git, &part, &content).await.unwrap();
    let other = sandbox.repo("other");
    other.commit_file("z", "z", "unrelated");
    let info = verify(&other.git().await, &part).await.unwrap();
    assert_eq!(info.prerequisites, [one]);
    assert!(!info.is_usable);
    assert!(info.problem.is_some());

    let spec = BundleRefspec {
        source: FullRefName::new("refs/heads/main").unwrap(),
        destination: FullRefName::new("refs/heads/imported").unwrap(),
        force: false,
    };
    fetch(&other.git().await, &file, &[spec]).await.unwrap();
    assert_eq!(other.rev("imported"), repo.rev("main"));

    let junk = sandbox.path().join("junk");
    std::fs::write(&junk, "nope").unwrap();
    assert_eq!(
        verify(&git, &junk).await.unwrap_err().kind,
        GitErrorKind::InvalidInput
    );
    assert!(create(&git, "relative".as_ref(), &all).await.is_err());
}
