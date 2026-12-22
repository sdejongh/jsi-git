//! Interrupts a rewrite at every stage. Afterwards the repository must be as it was, or its restore
//! point must bring everything back.

use std::{
    collections::BTreeMap,
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::Command,
};

use git_core::{
    GitErrorKind, RepoPath,
    rewrite::{
        HistoryFilter, PathPattern, PlanResult, Rewrite, RewriteOptions, RewriteResult, Secret,
        TextReplacement, execute, plan,
    },
    runner::{Git, GitBinary},
    testkit::{Sandbox, TestRepo},
    undo::{self, SnapshotRequest, UndoOutcome},
};

use crate::{
    number,
    state::{self, Visible},
};

/// Several branches and tags that change, files to delete, to create again and to modify, and
/// local changes elsewhere.
fn prepare(sandbox: &Sandbox) -> TestRepo {
    let repo = sandbox.repo("repo");
    repo.commit_file("kept", "1\n", "root");
    for number in 0..6 {
        repo.write(format!("secret/{number}"), "x\n".repeat(100));
        repo.write(format!("config/{number}"), "password: hunter2\n".repeat(50));
        repo.commit_file("log", format!("{number}\n"), "a commit");
        repo.run(&["branch", &format!("branch-{number}")]);
        repo.run(&["tag", "-a", "-m", "hunter2", &format!("tag-{number}")]);
    }
    repo.write("kept", "local\n");
    repo.write("log", "staged\n");
    repo.run(&["add", "log"]);
    repo.write("new", "untracked\n");
    repo
}

fn rewrite() -> Rewrite {
    Rewrite::FilterHistory {
        filter: HistoryFilter {
            remove_paths: vec![PathPattern::Path {
                path: RepoPath::try_from("secret").unwrap(),
            }],
            replace_text: vec![TextReplacement {
                find: Secret::new("hunter2"),
                replace: None,
            }],
            ..HistoryFilter::default()
        },
    }
}

/// What the application does.
async fn run(git: &Git) -> git_core::Result<()> {
    let (rewrite, options) = (rewrite(), RewriteOptions::default());
    let PlanResult::Ready { plan } = plan(git, &rewrite, &options).await? else {
        panic!("refused");
    };
    let names = plan.refs.iter().map(|reference| reference.name.clone());
    let request = SnapshotRequest::worktree("rewrite").with_refs(names);
    let run = async || execute(git, &rewrite, &options, &plan).await;
    let (result, _) = undo::protect(git, request, run).await?;
    assert!(matches!(result, RewriteResult::Done { .. }), "{result:?}");
    Ok(())
}

/// The process to kill: see [`interrupt`].
#[tokio::test]
#[ignore = "run by the other tests"]
async fn victim() {
    let Some(directory) = std::env::var_os("JSI_GIT_VICTIM") else {
        return;
    };
    let directory = PathBuf::from(directory);
    let binary = GitBinary::discover(Some(&directory.join("git")))
        .await
        .unwrap();
    let mut git = Git::new(binary, directory.join("repo"));
    for line in fs::read_to_string(directory.join("env")).unwrap().lines() {
        let (key, value) = line.split_once('=').unwrap();
        git = git.with_env(key, value);
    }
    fs::write(directory.join("count"), "0").unwrap();
    run(&git).await.unwrap();
}

/// Runs a rewrite where `git` is this script, which gets the number of the command in `$n`.
fn interrupt(sandbox: &Sandbox, script: &str) {
    let path = sandbox.path();
    let wrapper = path.join("git");
    // The first command asks for the version, before the count starts.
    let start = "test -e \"${0%/*}/count\" || exec git \"$@\"\n\
                 n=$(($(cat \"${0%/*}/count\") + 1)); echo $n > \"${0%/*}/count\"\n";
    fs::write(
        &wrapper,
        format!("#!/bin/sh\n{start}{script}\nexec git \"$@\"\n"),
    )
    .unwrap();
    fs::set_permissions(&wrapper, fs::Permissions::from_mode(0o755)).unwrap();
    let env: String = sandbox
        .env()
        .iter()
        .map(|(key, value)| format!("{key}={value}\n"))
        .collect();
    fs::write(path.join("env"), env).unwrap();
    Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "attack::victim", "--ignored", "--nocapture"])
        .env("JSI_GIT_VICTIM", &path)
        .output()
        .unwrap();
}

fn remove_locks(directory: &Path, found: &mut Vec<String>) {
    for entry in fs::read_dir(directory).unwrap().flatten() {
        let path = entry.path();
        if path.is_dir() {
            remove_locks(&path, found);
        } else if path
            .extension()
            .is_some_and(|extension| extension == "lock")
        {
            fs::remove_file(&path).unwrap();
            found.push(entry.file_name().to_string_lossy().into_owned());
        }
    }
}

/// Returns what was needed to have everything back.
async fn check(repo: &TestRepo, before: &Visible, context: &str) -> String {
    let mut locks = Vec::new();
    remove_locks(&repo.path().join(".git"), &mut locks);
    let fsck = repo.try_run(&["fsck", "--full", "--strict", "--no-dangling"]);
    assert_eq!(fsck.code, 0, "{fsck:?} {context}");
    let locks = if locks.is_empty() {
        ""
    } else {
        ", after removing locks"
    };
    if Visible::read(repo) == *before {
        return format!("intact{locks}");
    }
    let git = repo.git().await;
    let entry = undo::history(&git).await.unwrap().undo;
    let entry = entry.unwrap_or_else(|| panic!("changed without restore point: {context}"));
    let outcome = undo::undo(&git, &entry.id, !entry.finished).await;
    assert!(
        matches!(outcome, Ok(UndoOutcome::Done { .. })),
        "{outcome:?} {context}"
    );
    assert_eq!(Visible::read(repo), *before, "{context}");
    let state = if entry.finished {
        "undone"
    } else {
        "undone by force"
    };
    format!("{state}{locks}")
}

/// Kills the application before or after each of its commands. By default, only some of them.
#[tokio::test]
async fn a_killed_rewrite_can_be_undone() {
    let step = number("JSI_GIT_FUZZ_KILL_STEP", 31) as usize;
    let mut command: usize = 1;
    loop {
        let sandbox = Sandbox::new();
        let repo = prepare(&sandbox);
        let before = Visible::read(&repo);
        let is_after = command.is_multiple_of(2);
        let target = command.div_ceil(2);
        let run = if is_after { "git \"$@\"; " } else { "" };
        interrupt(
            &sandbox,
            &format!("test $n = {target} && {{ {run}kill -9 $PPID; exit 1; }}"),
        );
        let count = fs::read_to_string(sandbox.path().join("count")).unwrap();
        let result = check(&repo, &before, &format!("command {command}")).await;
        println!(
            "{} command {target}: {result}",
            if is_after { "after" } else { "before" }
        );
        if count.trim().parse::<usize>().unwrap() < target {
            assert!(command > 40, "the rewrite was not interrupted");
            return;
        }
        command += step;
    }
}

/// Another program commits to a branch at some point. Its commit must never be lost.
#[tokio::test]
async fn a_commit_made_during_a_rewrite_is_kept() {
    let step = number("JSI_GIT_FUZZ_KILL_STEP", 31) as usize;
    let mut command: usize = 1;
    loop {
        let sandbox = Sandbox::new();
        let repo = prepare(&sandbox);
        let before = state::read_refs(&repo);
        let parent = &before["refs/heads/branch-2"];
        let made = repo.run(&[
            "commit-tree",
            "-p",
            parent,
            "-m",
            "made meanwhile",
            "main^{tree}",
        ]);
        let made = made.trim();
        interrupt(
            &sandbox,
            &format!("test $n = {command} && git update-ref refs/heads/branch-2 {made}"),
        );
        let count = fs::read_to_string(sandbox.path().join("count")).unwrap();
        if count.trim().parse::<usize>().unwrap() < command {
            assert!(command > 40, "the rewrite was not interrupted");
            return;
        }
        let after = state::read_refs(&repo);
        // Itself, or rewritten like the others if it was there from the start.
        let message = repo.run(&["log", "-1", "--format=%s", "refs/heads/branch-2"]);
        assert_eq!(message, "made meanwhile\n", "command {command}");
        let others = |refs: &BTreeMap<String, String>| {
            let mut refs = refs.clone();
            refs.remove("refs/heads/branch-2");
            refs
        };
        let moved = others(&after)
            .iter()
            .filter(|(name, id)| before.get(*name) != Some(*id))
            .count();
        // All or nothing.
        assert!(
            moved == 0 || moved == before.len() - 1,
            "{moved} moved, command {command}"
        );
        println!("command {command}: {moved} other refs moved");
        assert_eq!(repo.read("kept"), b"local\n");
        let status = repo.run(&["status", "--porcelain"]);
        assert_eq!(status, " M kept\nM  log\n?? new\n", "command {command}");
        command += step;
    }
}

/// Stops git itself in the middle of the commands that change something, at each of its system
/// calls. Needs a library to preload that does it: see `docs/DEVELOPMENT.md`.
#[tokio::test]
#[ignore = "needs JSI_GIT_FUZZ_PRELOAD"]
async fn a_rewrite_whose_git_is_killed_can_be_undone() {
    let library = std::env::var("JSI_GIT_FUZZ_PRELOAD").unwrap();
    let step = number("JSI_GIT_FUZZ_KILL_STEP", 1);
    for (command, kills_all) in [
        ("update-ref", true),
        ("read-tree", true),
        ("update-ref", false),
        ("read-tree", false),
    ] {
        let mut call = 1;
        loop {
            let sandbox = Sandbox::new();
            let repo = prepare(&sandbox);
            let before = Visible::read(&repo);
            // The one of the rewrite, not of the restore point nor of the plan.
            let is_target = match command {
                "update-ref" => "*'rewrite: '*",
                _ => "*'read-tree -m -u '*",
            };
            let end = if kills_all { "kill -9 $PPID; " } else { "" };
            let script = format!(
                "case \"$*\" in *--dry-run*) ;; {is_target}) KILL_AT={call} KILL_FILE=\"${{0%/*}}/killed\" \
                 LD_PRELOAD={library} git \"$@\"; code=$?; \
                 test -e \"${{0%/*}}/killed\" && {{ {end}exit 137; }}; exit $code;; esac"
            );
            interrupt(&sandbox, &script);
            let was_killed = sandbox.path().join("killed").exists();
            let result = check(&repo, &before, &format!("{command}, call {call}")).await;
            println!("{command}, call {call}, application killed: {kills_all}: {result}");
            if !was_killed {
                assert!(call > 3, "git was not interrupted");
                break;
            }
            call += step;
        }
    }
}

/// Runs out of space at every stage. `TMPDIR` must be on a small disk of its own.
#[tokio::test]
#[ignore = "needs JSI_GIT_FUZZ_SMALL_DISK"]
async fn a_full_disk_loses_nothing() {
    let disk = PathBuf::from(std::env::var_os("JSI_GIT_FUZZ_SMALL_DISK").unwrap());
    let ballast = disk.join("ballast");
    let mut failures = 0;
    for free in (0..number("JSI_GIT_FUZZ_BLOCKS", 200)).map(|blocks| blocks * 4096) {
        let sandbox = Sandbox::new();
        assert!(sandbox.path().starts_with(&disk));
        let repo = prepare(&sandbox);
        let before = Visible::read(&repo);
        let git = repo.git().await;
        fill(&ballast, free);
        let result = run(&git).await;
        fs::remove_file(&ballast).unwrap();
        let state = check(&repo, &before, &format!("{free} bytes free")).await;
        match result {
            Err(error) => {
                failures += 1;
                assert_ne!(error.kind, GitErrorKind::CorruptRepository, "{error:?}");
                println!("{free} bytes free: {state}: {}", error.message);
            }
            Ok(()) => println!("{free} bytes free: {state}"),
        }
    }
    assert!(failures > 10);
}

/// Leaves this many bytes on the disk.
fn fill(ballast: &Path, free: u64) {
    let mut file = fs::File::create(ballast).unwrap();
    let block = [1; 4096];
    while std::io::Write::write_all(&mut file, &block).is_ok() {}
    let length = file.metadata().unwrap().len();
    file.set_len(length.saturating_sub(free)).unwrap();
}
