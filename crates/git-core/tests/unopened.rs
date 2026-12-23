//! What is told about a repository without git, compared with what git says.

#![allow(clippy::unwrap_used)]

use std::{fs, path::Path, sync::Arc};

use git_core::{
    GitError, GitErrorKind,
    repo::open,
    testkit::Sandbox,
    unopened::{Shape, Unopened, is_occupied, programs},
};

async fn agrees_with_git(sandbox: &Sandbox, path: &Path, shape: Shape) -> Unopened {
    let found = Unopened::find(path).unwrap();
    let repo = open(&sandbox.git(path).await).await.unwrap();
    assert_eq!(found.path, dunce::canonicalize(repo.git.cwd()).unwrap());
    assert_eq!(found.git_dir, dunce::canonicalize(&repo.git_dir).unwrap());
    assert_eq!(
        found.common_dir,
        dunce::canonicalize(&repo.common_dir).unwrap()
    );
    assert_eq!(found.shape, shape, "{path:?}");
    found
}

#[tokio::test]
async fn finds_what_git_finds() {
    let sandbox = Sandbox::new();
    let main = sandbox.repo("été à Liège");
    main.commit_file("sub/a.txt", "a\n", "first");
    let library = sandbox.repo("library");
    library.commit_file("b.txt", "b\n", "first");
    main.run(&[
        "submodule",
        "--quiet",
        "add",
        library.path().to_str().unwrap(),
        "libs/one",
    ]);
    let linked = sandbox.path().join("linked");
    main.run(&[
        "worktree",
        "add",
        "--quiet",
        "--detach",
        linked.to_str().unwrap(),
    ]);
    let bare = sandbox.bare("server.git");

    for path in ["", "sub", "sub/a.txt", ".git", ".git/hooks"] {
        let path = main.path().join(path);
        let cwd = if path.is_file() {
            path.parent().unwrap().to_owned()
        } else {
            path.clone()
        };
        let found = agrees_with_git(&sandbox, &cwd, Shape::Main).await;
        assert_eq!(Unopened::find(&path).unwrap(), found);
        assert!(!found.is_submodule());
    }
    let submodule = main.path().join("libs/one");
    let submodule = agrees_with_git(&sandbox, &submodule, Shape::Elsewhere).await;
    assert!(submodule.is_submodule());
    let worktree = agrees_with_git(&sandbox, &linked, Shape::Linked).await;
    assert!(!worktree.is_submodule());
    agrees_with_git(&sandbox, bare.path(), Shape::Bare).await;
    let reftable = sandbox.repo("unborn");
    agrees_with_git(&sandbox, reftable.path(), Shape::Main).await;

    let error = Unopened::find(&sandbox.home()).unwrap_err();
    assert!(error.is(GitErrorKind::NotARepository));
    let error = Unopened::find(&sandbox.path().join("missing")).unwrap_err();
    assert!(error.is(GitErrorKind::DirectoryNotFound));
}

#[tokio::test]
async fn a_folder_cannot_pass_for_the_worktree_of_another_repository() {
    let sandbox = Sandbox::new();
    let good = sandbox.repo("good");
    good.commit_file("a.txt", "a\n", "first");
    let linked = sandbox.path().join("linked");
    let path = linked.to_str().unwrap();
    good.run(&["worktree", "add", "--quiet", "--detach", path]);
    let evil = sandbox.path().join("evil");
    fs::create_dir(&evil).unwrap();
    // The path that is found has no link or short name left in it.
    let good_dir = dunce::canonicalize(good.path().join(".git")).unwrap();
    for target in [good_dir.clone(), good_dir.join("worktrees/linked")] {
        fs::write(evil.join(".git"), format!("gitdir: {}\n", target.display())).unwrap();
        let found = Unopened::find(&evil).unwrap();
        assert_eq!(found.common_dir, good_dir);
        assert_eq!(found.shape, Shape::Elsewhere);
    }
    #[cfg(unix)]
    for target in [&good_dir, &linked.join(".git")] {
        fs::remove_file(evil.join(".git")).unwrap();
        std::os::unix::fs::symlink(target, evil.join(".git")).unwrap();
        assert_eq!(Unopened::find(&evil).unwrap().shape, Shape::Elsewhere);
    }
    // Its own git directory, but the configuration of the other one and more.
    fs::remove_file(evil.join(".git")).unwrap();
    fs::create_dir(evil.join(".git")).unwrap();
    fs::write(evil.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
    fs::write(evil.join(".git/commondir"), good_dir.to_str().unwrap()).unwrap();
    fs::write(
        evil.join(".git/gitdir"),
        evil.join(".git").to_str().unwrap(),
    )
    .unwrap();
    assert_eq!(Unopened::find(&evil).unwrap().shape, Shape::Elsewhere);
    // A file that leads nowhere does not make git look in the parent folders.
    let nowhere = good.path().join("nowhere");
    fs::create_dir(&nowhere).unwrap();
    fs::write(nowhere.join(".git"), "gitdir: missing\n").unwrap();
    let error = Unopened::find(&nowhere).unwrap_err();
    assert!(error.is(GitErrorKind::NotARepository));
    assert!(is_occupied(&nowhere));
    assert!(!is_occupied(&sandbox.home()));
}

#[tokio::test]
async fn tells_what_would_run() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("r");
    let library = sandbox.repo("library");
    library.commit_file("b.txt", "b\n", "first");
    let url = library.path().to_str().unwrap();
    repo.run(&["submodule", "--quiet", "add", url, "libs/one"]);
    assert_eq!(
        programs(&Unopened::find(repo.path()).unwrap()),
        Default::default(),
        "nothing in a new repository"
    );

    repo.write(".git/hooks/pre-commit", "#!/bin/sh\n");
    repo.write(".git/hooks/pre-push.sample", "#!/bin/sh\n");
    repo.write(".husky/post-checkout", "#!/bin/sh\n");
    repo.write(".git/modules/libs/one/hooks/post-merge", "#!/bin/sh\n");
    repo.run(&["config", "core.hooksPath", ".husky"]);
    repo.run(&["config", "filter.x.clean", "sed 's/#/;/' \"a b\""]);
    repo.run(&["config", "alias.st", "status"]);
    repo.run(&["config", "http.https://a.example.extraHeader", "secret"]);
    repo.run(&["config", "includeIf.gitdir:~/x.path", "other"]);
    repo.write(
        ".git/config.worktree",
        "[core]\n\tfsmonitor = touch \u{202e}marker\n",
    );
    let found = programs(&Unopened::find(repo.path()).unwrap());
    let hooks: Vec<_> = found
        .hooks
        .iter()
        .map(|hook| (hook.name.as_str(), hook.submodule.as_deref()))
        .collect();
    assert_eq!(
        hooks,
        [
            ("pre-commit", None),
            ("post-checkout", None),
            ("post-merge", Some("libs/one"))
        ]
    );
    let settings: Vec<_> = found
        .settings
        .iter()
        .map(|setting| (setting.key.as_str(), setting.value.as_str()))
        .collect();
    assert_eq!(
        settings,
        [
            ("core.hooksPath", ".husky"),
            ("filter.x.clean", "sed 's/#/;/' \"a b\""),
            ("core.fsmonitor", "touch \u{fffd}marker"),
        ]
    );
    assert!(found.includes_files);
    assert!(!found.is_incomplete);
}

#[tokio::test]
async fn the_gate_is_asked_for_each_directory() {
    let sandbox = Sandbox::new();
    let good = sandbox.repo("good");
    let other = sandbox.repo("other");
    let allowed = good.path().to_owned();
    let git = good.git().await.with_gate(Arc::new(move |directory| {
        if directory == allowed {
            Ok(())
        } else {
            Err(GitError::new(GitErrorKind::UntrustedRepository, "no"))
        }
    }));
    open(&git).await.unwrap();
    let error = open(&git.at(other.path())).await.unwrap_err();
    assert!(error.is(GitErrorKind::UntrustedRepository));
}
