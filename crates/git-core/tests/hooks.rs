#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind,
    hooks::{
        Hook, HookName, HookState, RunHookOptions, create_from_sample, delete, disable, enable,
        list, read, run, write,
    },
    testkit::Sandbox,
};

fn name(name: &str) -> HookName {
    HookName::new(name).unwrap()
}

fn find<'a>(hooks: &'a [Hook], name: &str) -> &'a Hook {
    hooks.iter().find(|hook| hook.name == name).unwrap()
}

#[tokio::test]
async fn states_and_edition() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("mon dépôt");
    let git = repo.git().await;
    let pre_commit = name("pre-commit");
    let hooks = list(&git).await.unwrap().hooks;
    let has_samples = find(&hooks, "pre-commit").state == HookState::Sample;
    if has_samples {
        create_from_sample(&git, &pre_commit).await.unwrap();
        assert_eq!(
            create_from_sample(&git, &pre_commit)
                .await
                .unwrap_err()
                .kind,
            GitErrorKind::AlreadyExists
        );
        delete(&git, &pre_commit).await.unwrap();
    } else {
        eprintln!("skipped: this git installs no sample hooks");
    }

    write(&git, &pre_commit, "#!/bin/sh\nexit 0\n", false)
        .await
        .unwrap();
    let state = async || find(&list(&git).await.unwrap().hooks, "pre-commit").state;
    assert_eq!(state().await, HookState::Disabled);
    enable(&git, &pre_commit).await.unwrap();
    assert_eq!(state().await, HookState::Active);
    // Editing keeps the state.
    write(&git, &pre_commit, "#!/bin/sh\necho é\nexit 3\n", false)
        .await
        .unwrap();
    assert_eq!(state().await, HookState::Active);
    assert!(read(&git, &pre_commit).await.unwrap().contains("echo é"));
    disable(&git, &pre_commit).await.unwrap();
    assert_eq!(state().await, HookState::Disabled);
    enable(&git, &pre_commit).await.unwrap();

    let result = run(&git, &pre_commit, &RunHookOptions::default())
        .await
        .unwrap();
    assert_eq!(result.exit_code, Some(3));
    assert!(result.output.contains('é'), "{}", result.output);

    delete(&git, &pre_commit).await.unwrap();
    assert_eq!(
        enable(&git, &pre_commit).await.unwrap_err().kind,
        GitErrorKind::PathNotFound
    );
    assert!(HookName::new("../x").is_err());
    assert!(HookName::new("-x").is_err());
}

#[tokio::test]
async fn hooks_path_and_arguments() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    repo.run(&["config", "core.hooksPath", "my hooks"]);
    let git = repo.git().await;
    let hook = name("post-checkout");
    write(&git, &hook, "#!/bin/sh\necho \"got:$1:$2\"\n", true)
        .await
        .unwrap();
    assert!(repo.exists("my hooks/post-checkout"));
    let hooks = list(&git).await.unwrap();
    assert_eq!(hooks.configured_path.as_deref(), Some("my hooks"));
    assert_eq!(find(&hooks.hooks, "post-checkout").state, HookState::Active);
    let options = RunHookOptions {
        args: vec!["--flag".into(), "two words".into()],
        stdin_file: None,
    };
    let result = run(&git, &hook, &options).await.unwrap();
    assert_eq!(result.exit_code, Some(0));
    assert!(
        result.output.contains("got:--flag:two words"),
        "{}",
        result.output
    );
}

#[tokio::test]
async fn bare_repository() {
    let sandbox = Sandbox::new();
    let repo = sandbox.bare("bare.git");
    let git = repo.git().await;
    write(&git, &name("pre-receive"), "#!/bin/sh\n", true)
        .await
        .unwrap();
    assert!(repo.exists("hooks/pre-receive"));
}
