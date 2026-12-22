#![allow(clippy::unwrap_used)]

use git_core::{
    GitErrorKind, RepoPath,
    config::{
        AttributesFile, ConfigKey, ConfigScope, ConfigSection, ConfigTarget, IdentityProfile, add,
        add_include, aliases, check_mailmap, entries, get_all, identity, read_attributes,
        read_mailmap, remove_section, rename_section, replace_all, replace_value, set,
        set_identity, unset_all, unset_value, write_attributes, write_mailmap,
    },
    testkit::Sandbox,
};

fn key(name: &str) -> ConfigKey {
    ConfigKey::new(name).unwrap()
}

#[tokio::test]
async fn scopes_origins_and_odd_values() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("dépôt é");
    let git = repo.git().await;
    let value = "première ligne\nsecond \"line\" # ; \\ ";
    set(
        &git,
        &ConfigTarget::Local,
        &key("jsi.Sub Section é.Value"),
        value,
    )
    .await
    .unwrap();
    set(&git, &ConfigTarget::Local, &key("jsi.dash"), "--global")
        .await
        .unwrap();
    repo.run(&["config", "--local", "jsi.flag", "x"]);
    let found = get_all(&git, &key("JSI.Sub Section é.VALUE"))
        .await
        .unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].value.as_deref(), Some(value));
    assert_eq!(found[0].scope, ConfigScope::Local);
    assert!(found[0].origin.ends_with("config"), "{}", found[0].origin);
    assert!(std::path::Path::new(&found[0].origin).is_file());
    assert_eq!(
        get_all(&git, &key("jsi.dash")).await.unwrap()[0]
            .value
            .as_deref(),
        Some("--global")
    );
    let all = entries(&git).await.unwrap();
    assert!(
        all.iter()
            .any(|e| e.scope == ConfigScope::Global && e.key == "user.name")
    );
    // What the runner sets for itself is not shown.
    assert!(all.iter().all(|e| e.key != "color.ui"));
    // Works outside of a repository.
    assert!(
        !entries(&sandbox.git(sandbox.path()).await)
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn multiple_values_sections_and_includes() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    let local = ConfigTarget::Local;
    let name = key("jsi.list");
    add(&git, &local, &name, "a.*").await.unwrap();
    add(&git, &local, &name, "b").await.unwrap();
    assert_eq!(
        set(&git, &local, &name, "c").await.unwrap_err().kind,
        GitErrorKind::InvalidInput
    );
    replace_value(&git, &local, &name, "a.*", "z")
        .await
        .unwrap();
    let values = async || -> Vec<String> {
        let found = get_all(&git, &name).await.unwrap();
        found.into_iter().filter_map(|e| e.value).collect()
    };
    assert_eq!(values().await, ["z", "b"]);
    unset_value(&git, &local, &name, "z").await.unwrap();
    assert_eq!(values().await, ["b"]);
    add(&git, &local, &name, "c").await.unwrap();
    replace_all(&git, &local, &name, "only").await.unwrap();
    assert_eq!(values().await, ["only"]);
    rename_section(
        &git,
        &local,
        &ConfigSection::new("jsi").unwrap(),
        &ConfigSection::new("other").unwrap(),
    )
    .await
    .unwrap();
    assert!(values().await.is_empty());
    unset_all(&git, &local, &key("other.list")).await.unwrap();
    assert!(unset_all(&git, &local, &key("other.list")).await.is_err());
    set(&git, &local, &key("other.x"), "1").await.unwrap();
    remove_section(&git, &local, &ConfigSection::new("other").unwrap())
        .await
        .unwrap();

    let extra = sandbox.path().join("extra config");
    let extra = extra.to_str().unwrap().to_owned();
    let file = ConfigTarget::File {
        path: extra.clone(),
    };
    set(&git, &file, &key("jsi.included"), "yes").await.unwrap();
    add_include(&git, &local, Some("onbranch:main"), &extra)
        .await
        .unwrap();
    let found = get_all(&git, &key("jsi.included")).await.unwrap();
    assert_eq!(found[0].origin, extra);
    assert_eq!(found[0].scope, ConfigScope::Local);
    assert!(
        set(
            &git,
            &ConfigTarget::File {
                path: "relative".into()
            },
            &name,
            "x"
        )
        .await
        .is_err()
    );
}

#[tokio::test]
async fn secrets_are_masked_and_never_logged() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let log = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let seen = log.clone();
    let git = repo
        .git()
        .await
        .with_observer(std::sync::Arc::new(move |record| {
            seen.lock().unwrap().push(record.command.clone());
        }));
    let local = ConfigTarget::Local;
    for (name, value) in [
        ("sendemail.smtpPass", "hunter2secret"),
        ("http.https://host/.extraheader", "X-Thing: hunter2secret"),
        ("remote.origin.url", "https://u:hunter2secret@host/x"),
        ("url.https://hunter2secret@host/.insteadOf", "h:"),
        ("http.proxy", "u:hunter2secret@proxy:8080"),
    ] {
        set(&git, &local, &key(name), value).await.unwrap();
    }
    let all = entries(&git).await.unwrap();
    assert!(!format!("{all:?}").contains("hunter2secret"), "{all:?}");
    assert_eq!(all.iter().filter(|e| e.is_masked).count(), 5);
    let commands = log.lock().unwrap().join("\n");
    assert!(!commands.contains("hunter2secret"), "{commands}");
    // Writing back what is displayed would lose the secret.
    for (name, shown) in [
        ("sendemail.smtpPass", "***"),
        ("remote.origin.url", "https://***@host/x"),
    ] {
        assert!(set(&git, &local, &key(name), shown).await.is_err());
    }
    // A masked key can still be removed.
    unset_all(&git, &local, &key("url.https://***@host/.insteadof"))
        .await
        .unwrap();
    assert!(repo.try_run(&["config", "--get-regexp", "^url"]).code == 1);
}

#[tokio::test]
async fn aliases_identity_and_programs() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    sandbox.set_global_config("alias.st", "status -s");
    sandbox.set_global_config("alias.boom", "!touch boom");
    sandbox.set_global_config("core.sshCommand", "ssh -i x");
    sandbox.set_global_config("core.fsmonitor", "false");
    let git = repo.git().await;
    let found = aliases(&git).await.unwrap();
    let found: Vec<_> = found
        .iter()
        .map(|a| (a.name.as_str(), a.runs_shell))
        .collect();
    assert_eq!(found, [("boom", true), ("st", false)]);
    let all = entries(&git).await.unwrap();
    let runs = |name: &str| all.iter().find(|e| e.key == name).unwrap().runs_program;
    assert!(runs("core.sshcommand") && runs("alias.boom"));
    assert!(!runs("alias.st") && !runs("core.fsmonitor") && !runs("user.name"));

    let profile = IdentityProfile {
        name: Some("Zoé Ünal".into()),
        email: Some("z@example.org".into()),
        sign_commits: Some(false),
        ..IdentityProfile::default()
    };
    set_identity(&git, &ConfigTarget::Local, &profile)
        .await
        .unwrap();
    let current = identity(&git).await.unwrap();
    assert_eq!(current.name.unwrap().value, "Zoé Ünal");
    assert_eq!(current.email.unwrap().scope, ConfigScope::Local);
    set_identity(&git, &ConfigTarget::Local, &IdentityProfile::default())
        .await
        .unwrap();
    assert_eq!(
        identity(&git).await.unwrap().name.unwrap().scope,
        ConfigScope::Global
    );
}

#[tokio::test]
async fn mailmap_and_attributes() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    assert_eq!(read_mailmap(&git).await.unwrap(), "");
    write_mailmap(&git, "Ada L <ada@example.org> <old@example.org>\n")
        .await
        .unwrap();
    let mapped = check_mailmap(&git, &["X <old@example.org>".into()])
        .await
        .unwrap();
    assert_eq!(mapped, ["Ada L <ada@example.org>"]);
    assert!(check_mailmap(&git, &["nope".into()]).await.is_err());

    let files = [
        AttributesFile::Worktree { directory: None },
        AttributesFile::Worktree {
            directory: Some(RepoPath::try_from("sous dossier").unwrap()),
        },
        AttributesFile::Info,
        AttributesFile::Global,
    ];
    for file in &files {
        assert_eq!(read_attributes(&git, file).await.unwrap(), "");
        write_attributes(&git, file, "*.bin binary\n")
            .await
            .unwrap();
        assert_eq!(read_attributes(&git, file).await.unwrap(), "*.bin binary\n");
    }
    // The global one is that of the sandbox.
    assert!(sandbox.home().join(".config/git/attributes").is_file());
}

#[cfg(unix)]
#[tokio::test]
async fn files_are_not_written_through_links() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    let git = repo.git().await;
    let victim = sandbox.path().join("victim");
    std::fs::write(&victim, "safe").unwrap();
    std::os::unix::fs::symlink(&victim, repo.path().join(".mailmap")).unwrap();
    std::os::unix::fs::symlink(&victim, repo.path().join(".gitattributes")).unwrap();
    assert!(write_mailmap(&git, "x").await.is_err());
    let file = AttributesFile::Worktree { directory: None };
    assert!(write_attributes(&git, &file, "x").await.is_err());
    assert_eq!(std::fs::read(victim).unwrap(), b"safe");
}
