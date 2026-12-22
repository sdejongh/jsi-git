//! Worktrees, submodules, investigation, configuration, hooks, maintenance and running programs.

#![allow(clippy::unwrap_used)]

mod support;

use std::time::Duration;

use jsi_git_app::{events::AppEvent, ids::OpId};
use serde_json::{Value, json};
use support::{
    Options,
    page::{Page, observe},
};

fn kind(page: &Page, command: &str, args: Value) -> Value {
    page.try_call(command, args).unwrap_err()["kind"].clone()
}

/// What a program printed, as the page received it.
fn printed(page: &Page, op: &str) -> String {
    let seen = page.app.seen.lock().unwrap();
    seen.iter()
        .filter_map(|event| match event {
            AppEvent::ConsoleOutput(output) if output.op_id == OpId(op.to_owned()) => {
                Some(output.text.as_str())
            }
            _ => None,
        })
        .collect()
}

/// Cancels an operation as soon as an event matches.
fn cancel_when(page: &Page, op: &str, matches: fn(&AppEvent) -> bool) {
    let (state, seen) = (page.app.state.clone(), page.app.seen.clone());
    let op = OpId(op.to_owned());
    tokio::spawn(async move {
        while !seen.lock().unwrap().iter().any(matches) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        state.operations.cancel(&op);
    });
}

#[tokio::test(flavor = "multi_thread")]
async fn nothing_irreversible_without_confirmation() {
    let page = Page::new().await;
    let (repo, id) = page.repo("r").await;
    let existing = repo.path().join("a.txt");
    let elsewhere = page.app.sandbox.path().join("elsewhere");
    let cases = [
        (
            "worktree_remove",
            json!({ "path": elsewhere, "options": { "force": true } }),
        ),
        ("worktree_prune", json!({ "dryRun": false })),
        (
            "submodule_update",
            json!({ "paths": [], "options": { "force": true } }),
        ),
        (
            "submodule_deinit",
            json!({ "paths": [], "force": true, "all": true }),
        ),
        ("submodule_remove", json!({ "path": "sub", "force": true })),
        (
            "submodule_foreach",
            json!({ "command": "true", "recursive": false, "opId": "x" }),
        ),
        ("reflog_expire", json!({})),
        ("reflog_delete_entry", json!({ "index": 0 })),
        ("rewrite_purge", json!({ "old": [] })),
        ("lfs_unlock", json!({ "path": "a.txt", "force": true })),
        (
            "lfs_prune",
            json!({ "dryRun": false, "verifyRemote": false }),
        ),
        ("maint_gc", json!({})),
        (
            "maint_repack",
            json!({ "options": { "all": true, "deleteRedundant": true } }),
        ),
        ("maint_prune", json!({ "dryRun": false })),
        ("maint_run", json!({ "tasks": ["gc"], "auto": false })),
        ("maint_run", json!({ "tasks": [], "auto": false })),
        (
            "plumbing_migrate_ref_format",
            json!({ "format": "reftable", "dryRun": false }),
        ),
        (
            "config_replace_all",
            json!({ "target": { "type": "local" }, "key": "a.b", "value": "c" }),
        ),
        (
            "config_unset_all",
            json!({ "target": { "type": "local" }, "key": "core.bare" }),
        ),
        (
            "config_unset_value",
            json!({ "target": { "type": "local" }, "key": "core.bare", "value": "false" }),
        ),
        (
            "config_remove_section",
            json!({ "target": { "type": "local" }, "section": "core" }),
        ),
        (
            "config_write_attributes",
            json!({ "file": { "type": "global" }, "content": "" }),
        ),
        (
            "hooks_write",
            json!({ "name": "pre-commit", "content": "", "enable": true }),
        ),
        ("hooks_delete", json!({ "name": "pre-commit" })),
        ("notes_abort_merge", json!({})),
        (
            "patch_email_send",
            json!({ "request": { "patches": [], "to": [] }, "confirmation": "x" }),
        ),
        ("patch_imap_send", json!({ "patches": [] })),
        (
            "interop_svn",
            json!({ "action": { "type": "dcommit", "dryRun": false } }),
        ),
        (
            "interop_p4",
            json!({ "action": { "type": "submit", "dryRun": false } }),
        ),
        (
            "files_save",
            json!({ "revision": "HEAD", "path": "a.txt", "destination": existing, "options": { "overwrite": true } }),
        ),
        (
            "files_archive",
            json!({ "revision": "HEAD", "destination": existing, "options": { "format": "zip", "overwrite": true } }),
        ),
        ("bundle_create", json!({ "file": existing })),
        ("interop_fast_export", json!({ "file": existing })),
    ];
    let before = observe(&repo);
    for (command, mut args) in cases {
        args["repoId"] = json!(id);
        assert_eq!(
            kind(&page, command, args.clone()),
            "confirmationRequired",
            "{command}"
        );
        args["confirmed"] = json!(false);
        assert_eq!(
            kind(&page, command, args),
            "confirmationRequired",
            "{command}"
        );
    }
    assert_eq!(observe(&repo), before);
    assert_eq!(repo.read("a.txt"), b"one\n");
}

#[tokio::test(flavor = "multi_thread")]
async fn worktrees() {
    let page = Page::new().await;
    let (repo, id) = page.repo("r").await;
    repo.run(&["branch", "topic"]);
    repo.commit_file("a.txt", "two\n", "second");
    let path = page.app.sandbox.path().join("été tree");
    let add = json!({ "repoId": id, "path": path,
        "checkout": { "type": "newBranch", "name": "topic", "start": "HEAD", "reset": true } });
    let before = repo.rev("topic");
    page.call("worktree_add", add.clone());
    assert_eq!(repo.rev("topic"), repo.rev("HEAD"));
    let undo = json!({ "repoId": id, "force": false });
    // A branch does not move under the feet of a worktree.
    assert_eq!(kind(&page, "undo_undo", undo.clone()), "branchCheckedOut");
    page.call("worktree_remove", json!({ "repoId": id, "path": path }));
    assert_eq!(page.call("undo_undo", undo)["type"], "done");
    assert_eq!(repo.rev("topic"), before);
    page.call("worktree_add", add);
    let list = page.call("worktree_list", json!({ "repoId": id }));
    assert_eq!(list.as_array().unwrap().len(), 2);
    let at = json!({ "repoId": id, "path": path });
    page.call(
        "worktree_lock",
        json!({ "repoId": id, "path": path, "reason": "usb" }),
    );
    page.call("worktree_unlock", at.clone());
    let listed = json!({ "repoId": id, "path": list[1]["path"] });
    let content = page.call("worktree_content", listed);
    assert_eq!(content["changed"], json!([]));
    let moved = page.app.sandbox.path().join("moved");
    page.call(
        "worktree_move",
        json!({ "repoId": id, "path": path, "newPath": moved, "force": false }),
    );
    page.call("worktree_repair", json!({ "repoId": id, "paths": [moved] }));
    std::fs::write(repo.path().join(".git/info/exclude"), "*.env\n").unwrap();
    std::fs::write(moved.join("secret.env"), "x").unwrap();
    let remove = json!({ "repoId": id, "path": moved });
    // Git would delete it without a word.
    let refused = kind(&page, "worktree_remove", remove);
    assert_eq!(refused, "confirmationRequired");
    assert!(moved.join("secret.env").exists());
    let remove = json!({ "repoId": id, "path": moved, "confirmed": true });
    page.call("worktree_remove", remove);
    let pruned = page.call("worktree_prune", json!({ "repoId": id, "dryRun": true }));
    assert_eq!(pruned, json!([]));
}

#[tokio::test(flavor = "multi_thread")]
async fn submodules() {
    let page = Page::new().await;
    let library = page.app.sandbox.repo("library");
    library.commit_file("lib.txt", "library\n", "library");
    let (repo, id) = page.repo("r").await;
    let add = json!({ "repoId": id, "url": library.path(), "path": "sub" });
    page.call("submodule_add", add);
    repo.commit("with a submodule");
    let list = page.call("submodule_list", json!({ "repoId": id, "recursive": true }));
    let one = json!({ "repoId": id, "path": list[0]["path"] });
    assert_eq!(page.call("submodule_content", one)["ignored"], json!([]));
    assert_eq!(list[0]["state"], "upToDate");

    let sub = repo.path().join("sub");
    let module = page.app.sandbox.at(sub.clone());
    let module_id = page.app.add(&sub).await;
    let change = || std::fs::write(sub.join("lib.txt"), "my work\n").unwrap();
    let restore = || {
        let undo = json!({ "repoId": module_id, "force": true });
        assert_eq!(page.call("undo_undo", undo)["type"], "done");
        assert_eq!(module.read("lib.txt"), b"my work\n");
        module.run(&["checkout", "--quiet", "--", "lib.txt"]);
    };

    change();
    let update =
        json!({ "repoId": id, "paths": [], "options": { "force": true }, "confirmed": true });
    // Git only checks out again what is at another commit.
    module.commit_all("local");
    change();
    page.call("submodule_update", update);
    assert_eq!(module.read("lib.txt"), b"library\n");
    restore();
    module.run(&["checkout", "--quiet", "--detach", "origin/main"]);

    change();
    let exclude = repo.path().join(".git/modules/sub/info/exclude");
    std::fs::write(exclude, "*.env\n").unwrap();
    std::fs::write(sub.join("secret.env"), "x").unwrap();
    for (command, args) in [
        (
            "submodule_deinit",
            json!({ "repoId": id, "paths": [], "force": false, "all": true }),
        ),
        (
            "submodule_remove",
            json!({ "repoId": id, "path": "sub", "force": false }),
        ),
    ] {
        assert_eq!(kind(&page, command, args), "confirmationRequired");
    }
    let deinit =
        json!({ "repoId": id, "paths": ["sub"], "force": true, "all": false, "confirmed": true });
    page.call("submodule_deinit", deinit);
    assert!(!sub.join("lib.txt").exists());
    let again = json!({ "repoId": id, "paths": [], "options": { "init": true } });
    page.call("submodule_update", again.clone());
    restore();

    let paths = json!({ "repoId": id, "paths": [] });
    page.call("submodule_init", paths);
    page.call(
        "submodule_sync",
        json!({ "repoId": id, "paths": [], "recursive": true }),
    );
    page.call(
        "submodule_fetch",
        json!({ "repoId": id, "recursive": true }),
    );
    page.call(
        "submodule_set_branch",
        json!({ "repoId": id, "path": "sub", "branch": "main" }),
    );
    page.call(
        "submodule_set_url",
        json!({ "repoId": id, "path": "sub", "url": library.path() }),
    );
    repo.commit_all("settings");

    let command = json!({ "repoId": id, "command": "echo inside-$sm_path", "recursive": false,
        "confirmed": true, "opId": "each" });
    let output = page.call("submodule_foreach", command);
    assert!(output.as_str().unwrap().contains("inside-sub"));
    assert!(printed(&page, "each").contains("inside-sub"));

    let index = repo.run(&["ls-files", "--stage"]);
    let modules = repo.read(".gitmodules");
    page.call(
        "submodule_remove",
        json!({ "repoId": id, "path": "sub", "force": false }),
    );
    assert!(!repo.exists(".gitmodules") || repo.read(".gitmodules").is_empty());
    let undo = json!({ "repoId": id, "force": false });
    assert_eq!(page.call("undo_undo", undo)["type"], "done");
    assert_eq!(repo.run(&["ls-files", "--stage"]), index);
    assert_eq!(repo.read(".gitmodules"), modules);
}

#[tokio::test(flavor = "multi_thread")]
async fn subtrees() {
    let page = Page::new().await;
    let (repo, id) = page.repo("r").await;
    let repo_args = json!({ "repoId": id });
    assert_eq!(page.call("subtree_list", repo_args.clone()), json!([]));
    if page.call("subtree_installed", repo_args) != true {
        eprintln!("skipped: git subtree is not installed");
        return;
    }
    let other = page.app.sandbox.repo("other");
    other.commit_file("lib.txt", "library\n", "library");
    let add = json!({ "repoId": id, "prefix": "vendor", "repository": other.path(),
        "reference": "main", "options": { "squash": true } });
    page.undone(&repo, "subtree_add", add.clone(), "subtreeAdd");
    page.call("subtree_add", add.clone());
    other.commit_file("lib.txt", "newer\n", "newer");
    page.undone(&repo, "subtree_pull", add, "subtreePull");
    repo.run(&["fetch", "--quiet", other.path().to_str().unwrap(), "main"]);
    let merge = json!({ "repoId": id, "prefix": "vendor", "commit": other.rev("main"),
        "options": { "squash": true } });
    page.undone(&repo, "subtree_merge", merge, "subtreeMerge");
    let split = json!({ "repoId": id, "prefix": "vendor", "branch": "extracted" });
    page.call("subtree_split", split);
}

#[tokio::test(flavor = "multi_thread")]
async fn large_files() {
    // git-lfs cannot list patterns without the system attributes.
    let page = Page::with(Options {
        git_env: vec![("GIT_ATTR_NOSYSTEM".to_owned(), "0".to_owned())],
        ..Options::default()
    })
    .await;
    let (repo, id) = page.repo("r").await;
    let repo_args = json!({ "repoId": id });
    if page.call("lfs_info", repo_args.clone())["installed"] != true {
        eprintln!("skipped: git lfs is not installed");
        return;
    }
    repo.commit_file("big.bin", "0123456789\n", "big");
    // A restore point exists, which must not be rewritten along with everything else.
    repo.run(&["branch", "other"]);
    page.call(
        "branch_delete",
        json!({ "repoId": id, "name": "other", "force": true }),
    );
    let points = || repo.run(&["for-each-ref", "refs/jsi-git/undo"]);
    let older = points();
    let observed = || {
        (
            repo.run(&["for-each-ref", "--exclude=refs/jsi-git"]),
            repo.run(&["status", "--porcelain"]),
            repo.read("big.bin"),
        )
    };
    let before = observed();
    let migrate = json!({ "repoId": id, "migration": "import",
        "options": { "include": ["*.bin"], "everything": true } });
    page.call("lfs_migrate", migrate);
    assert_ne!(observed(), before);
    assert!(points().contains(older.trim()), "{}", points());
    let undo = json!({ "repoId": id, "force": false });
    let outcome = page.call("undo_undo", undo);
    assert_eq!(outcome["type"], "done", "{outcome}");
    assert_eq!(observed(), before);

    page.call("lfs_install", json!({ "repoId": id, "local": true }));
    page.call(
        "lfs_track",
        json!({ "repoId": id, "patterns": ["*.iso"], "lockable": false }),
    );
    assert!(
        page.call("lfs_patterns", repo_args.clone())
            .to_string()
            .contains("*.iso")
    );
    page.call(
        "lfs_untrack",
        json!({ "repoId": id, "patterns": ["*.iso"] }),
    );
    page.call("lfs_files", repo_args.clone());
    page.call("lfs_status", repo_args);
    page.call(
        "lfs_prune",
        json!({ "repoId": id, "dryRun": true, "verifyRemote": false }),
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn investigating() {
    let page = Page::new().await;
    let (repo, id) = page.repo("r").await;
    let good = repo.rev("HEAD");
    repo.commit_file("b.txt", "fine\n", "fine");
    repo.commit_file("a.txt", "broken\n", "break");
    repo.commit_file("b.txt", "still\n", "later");

    let start = json!({ "repoId": id, "options": { "bad": "HEAD", "good": [good] } });
    page.call("bisect_start", start);
    let repo_args = json!({ "repoId": id });
    page.call("bisect_state", repo_args.clone());
    page.call("bisect_candidates", repo_args.clone());
    let run = json!({ "repoId": id, "opId": "run",
        "command": "echo testing; if grep -q broken a.txt; then exit 1; fi" });
    let result = page.call("bisect_run", run);
    assert_eq!(result["state"]["outcome"]["type"], "found", "{result}");
    assert!(printed(&page, "run").contains("testing"));
    let log = page.call("bisect_log", repo_args.clone());
    page.call("bisect_reset", repo_args.clone());
    page.call("bisect_replay", json!({ "repoId": id, "log": log }));
    let mark = json!({ "repoId": id, "verdict": "skip", "revisions": [] });
    let _ = page.try_call("bisect_mark", mark);
    page.call("bisect_reset", repo_args.clone());

    let entries = page.call("reflog_entries", repo_args.clone());
    assert!(!entries.as_array().unwrap().is_empty());
    repo.run(&["commit", "--quiet", "--amend", "-m", "amended"]);
    let lost = page.call("reflog_lost_commits", repo_args.clone());
    assert_eq!(lost[0]["subject"], "later");
    page.call(
        "reflog_recover",
        json!({ "repoId": id, "commit": lost[0]["oid"], "branch": "found" }),
    );
    page.call(
        "reflog_delete_entry",
        json!({ "repoId": id, "index": 1, "confirmed": true }),
    );
    page.call("reflog_expire", json!({ "repoId": id, "confirmed": true }));

    let file = json!({ "repoId": id, "path": "a.txt" });
    let blame = page.call("blame_file", file.clone());
    assert_eq!(blame["commits"][0]["subject"], "break");
    let found = page.call(
        "search_grep",
        json!({ "repoId": id, "query": { "pattern": "brok" } }),
    );
    assert_eq!(found["matches"], 1);
    let history = page.call("history_file", file);
    assert_eq!(history["entries"].as_array().unwrap().len(), 2);
    page.call(
        "history_lines",
        json!({ "repoId": id, "path": "a.txt", "range": { "type": "lines", "start": 1, "end": 1 } }),
    );
    page.call(
        "history_signatures",
        json!({ "repoId": id, "revisions": ["HEAD"] }),
    );
    let people = page.call("history_shortlog", repo_args.clone());
    // The recovered branch too.
    assert_eq!(people[0]["commits"], 5);
    page.call("history_describe", repo_args.clone());
    page.call(
        "history_name_rev",
        json!({ "repoId": id, "revision": "HEAD" }),
    );
    page.call(
        "history_cherry",
        json!({ "repoId": id, "upstream": "found", "head": "HEAD" }),
    );
    let tree = json!({ "repoId": id, "revision": "HEAD" });
    assert_eq!(
        page.call("files_tree", tree.clone())
            .as_array()
            .unwrap()
            .len(),
        2
    );
    page.call("files_last_changes", tree);
    let read = json!({ "repoId": id, "revision": "HEAD", "path": "a.txt" });
    assert_eq!(page.call("files_read", read)["data"]["type"], "text");
    let saved = page.app.sandbox.path().join("saved");
    page.call(
        "files_save",
        json!({ "repoId": id, "revision": "HEAD", "path": "a.txt", "destination": saved }),
    );
    let archive = page.app.sandbox.path().join("all.zip");
    page.call(
        "files_archive",
        json!({ "repoId": id, "revision": "HEAD", "destination": archive, "options": { "format": "zip" } }),
    );
    page.call(
        "files_attributes",
        json!({ "repoId": id, "paths": ["a.txt"] }),
    );
    let sides = json!({ "repoId": id,
        "target": { "type": "commit", "revision": "HEAD" }, "path": "b.txt" });
    assert_eq!(
        page.call("diff_sides", sides)["new"]["data"]["text"],
        "still\n"
    );
    page.call("diff_configured_tool", repo_args);
    repo.run(&["config", "difftool.fake.cmd", "true"]);
    page.call(
        "diff_external",
        json!({ "repoId": id, "target": { "type": "unstaged" }, "paths": [], "tool": "fake", "opId": "d" }),
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn configuration() {
    let page = Page::new().await;
    let (repo, id) = page.repo("r").await;
    let local = json!({ "type": "local" });
    let set = |key: &str, value: &str| json!({ "repoId": id, "target": local, "key": key, "value": value });
    page.call("config_set", set("sendemail.smtpPass", "hunter2secret"));
    page.call("config_add", set("test.many", "one"));
    let got = page.call(
        "config_get_all",
        json!({ "repoId": id, "key": "sendemail.smtpPass" }),
    );
    assert_eq!(got[0]["value"], "***");
    let entries = page.call("config_entries", json!({ "repoId": id }));
    assert!(!entries.to_string().contains("hunter2secret"));
    assert!(!page.app.everything_sent().contains("hunter2secret"));
    page.call(
        "config_replace_value",
        json!({ "repoId": id, "target": local, "key": "test.many", "old": "one", "new": "two" }),
    );
    let mut replace = set("test.many", "three");
    replace["confirmed"] = json!(true);
    page.call("config_replace_all", replace.clone());
    page.call("config_unset_value", replace.clone());
    page.call("config_add", set("test.other", "x"));
    page.call(
        "config_rename_section",
        json!({ "repoId": id, "target": local, "old": "test", "new": "renamed" }),
    );
    replace["key"] = json!("renamed.other");
    page.call("config_unset_all", replace);
    page.call("config_add", set("renamed.other", "x"));
    page.call(
        "config_remove_section",
        json!({ "repoId": id, "target": local, "section": "renamed", "confirmed": true }),
    );
    let include = page.app.sandbox.path().join("included");
    page.call(
        "config_add_include",
        json!({ "repoId": id, "target": local, "path": include }),
    );
    page.call("config_aliases", json!({ "repoId": id }));
    page.call(
        "config_set_identity",
        json!({ "repoId": id, "target": local, "profile": { "name": "Ann", "email": "ann@example.com" } }),
    );
    let identity = page.call("config_identity", json!({ "repoId": id }));
    assert_eq!(identity["name"]["value"], "Ann");

    repo.commit_file(".gitignore", ".mailmap\n", "ignore the mailmap");
    repo.write(".mailmap", "A <a@b> <c@d>\n");
    let write = json!({ "repoId": id, "content": "B <b@b> <c@d>\n" });
    page.call("config_write_mailmap", write);
    assert_eq!(repo.read(".mailmap"), b"B <b@b> <c@d>\n");
    let undo = json!({ "repoId": id, "force": false });
    assert_eq!(page.call("undo_undo", undo.clone())["type"], "done");
    assert_eq!(
        repo.read(".mailmap"),
        b"A <a@b> <c@d>\n",
        "although ignored"
    );
    page.call("config_read_mailmap", json!({ "repoId": id }));
    page.call(
        "config_check_mailmap",
        json!({ "repoId": id, "contacts": ["<c@d>"] }),
    );

    let file = json!({ "type": "worktree" });
    let write = json!({ "repoId": id, "file": file, "content": "*.txt text\n" });
    page.call("config_write_attributes", write);
    assert_eq!(
        page.call(
            "config_read_attributes",
            json!({ "repoId": id, "file": file })
        ),
        "*.txt text\n"
    );
    assert_eq!(page.call("undo_undo", undo)["type"], "done");
    assert!(!repo.exists(".gitattributes"));
}

/// Before any repository is open, the settings of the user can be read and changed.
#[tokio::test(flavor = "multi_thread")]
async fn configuration_without_a_repository() {
    let page = Page::new().await;
    let global = json!({ "type": "global" });
    page.call(
        "config_set",
        json!({ "target": global, "key": "init.defaultBranch", "value": "trunk" }),
    );
    let value = |entries: &Value| {
        let entries = entries.as_array().unwrap();
        assert!(entries.iter().all(|entry| entry["scope"] != "local"));
        let found = entries
            .iter()
            .rfind(|entry| entry["key"] == "init.defaultbranch");
        found.map(|entry| entry["value"].clone())
    };
    assert_eq!(
        value(&page.call("config_entries", json!({}))),
        Some(json!("trunk"))
    );
    let mut unset = json!({ "target": global, "key": "init.defaultBranch" });
    assert_eq!(
        kind(&page, "config_unset_all", unset.clone()),
        "confirmationRequired"
    );
    unset["confirmed"] = json!(true);
    page.call("config_unset_all", unset);
    assert_ne!(
        value(&page.call("config_entries", json!({}))),
        Some(json!("trunk"))
    );
    assert!(
        page.try_call(
            "config_set",
            json!({ "target": { "type": "local" }, "key": "a.b", "value": "c" }),
        )
        .is_err()
    );
    let runs = |key: &str, value: &str| {
        page.call("config_runs_program", json!({ "key": key, "value": value }))
    };
    assert_eq!(runs("alias.x", "!rm"), true);
    assert_eq!(runs("alias.x", "log"), false);
}

#[tokio::test(flavor = "multi_thread")]
async fn hooks() {
    let page = Page::new().await;
    let (_repo, id) = page.repo("r").await;
    let name = json!({ "repoId": id, "name": "pre-commit" });
    page.call(
        "hooks_write",
        json!({ "repoId": id, "name": "pre-commit", "enable": true, "confirmed": true,
            "content": "#!/bin/sh\necho checking \"$@\"\nexit 3\n" }),
    );
    let run = json!({ "repoId": id, "name": "pre-commit", "opId": "hook",
        "options": { "args": ["now"] } });
    let result = page.call("hooks_run", run);
    assert_eq!(result["exitCode"], 3);
    assert!(result["output"].as_str().unwrap().contains("checking now"));
    assert!(printed(&page, "hook").contains("checking now"));
    page.call("hooks_disable", name.clone());
    page.call("hooks_enable", name.clone());
    page.call("hooks_read", name.clone());
    page.call("hooks_list", json!({ "repoId": id }));
    page.call(
        "hooks_delete",
        json!({ "repoId": id, "name": "pre-commit", "confirmed": true }),
    );
    let _ = page.try_call("hooks_create_from_sample", name);

    page.call(
        "hooks_write",
        json!({ "repoId": id, "name": "pre-push", "enable": true, "confirmed": true,
            "content": "#!/bin/sh\necho started\nexec sleep 60\n" }),
    );
    cancel_when(
        &page,
        "slow",
        |event| matches!(event, AppEvent::ConsoleOutput(output) if output.text.contains("started")),
    );
    let run = json!({ "repoId": id, "name": "pre-push", "opId": "slow" });
    assert_eq!(kind(&page, "hooks_run", run), "cancelled");
}

#[tokio::test(flavor = "multi_thread")]
async fn serving() {
    let page = Page::new().await;
    let (_repo, id) = page.repo("r").await;
    let components = page.call("interop_components", json!({ "repoId": id }));
    if components["daemon"] != true {
        eprintln!("skipped: git daemon is not installed");
        return;
    }
    let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = free.local_addr().unwrap().port();
    drop(free);
    cancel_when(&page, "serve", |event| {
        matches!(event, AppEvent::DaemonReady(_))
    });
    let serve = json!({ "repoId": id, "options": { "port": port }, "opId": "serve" });
    page.call("interop_daemon", serve);
}

#[tokio::test(flavor = "multi_thread")]
async fn maintenance_and_sparse_checkouts() {
    let page = Page::new().await;
    let (repo, id) = page.repo("r").await;
    repo.commit_file("dir/b.txt", "b\n", "second");
    let repo_args = json!({ "repoId": id });
    page.call("maint_pack_refs", repo_args.clone());
    page.call(
        "maint_write_commit_graph",
        json!({ "repoId": id, "changedPaths": true }),
    );
    page.call("maint_verify_commit_graph", repo_args.clone());
    page.call("maint_gc", json!({ "repoId": id, "confirmed": true }));
    page.call(
        "maint_gc",
        json!({ "repoId": id, "options": { "prune": "never", "keepReflogs": true } }),
    );
    page.call("maint_repack", json!({ "repoId": id }));
    page.call(
        "maint_multi_pack_index",
        json!({ "repoId": id, "action": "write" }),
    );
    page.call("maint_prune", json!({ "repoId": id, "dryRun": true }));
    assert_eq!(
        page.call("maint_fsck", repo_args.clone())["isHealthy"],
        true
    );
    page.call("maint_count_objects", repo_args.clone());
    let large = page.call("maint_large_objects", json!({ "repoId": id, "count": 5 }));
    assert!(!large.as_array().unwrap().is_empty());
    page.call(
        "maint_run",
        json!({ "repoId": id, "tasks": ["commitGraph"], "auto": false }),
    );
    page.call("maint_register", repo_args.clone());
    assert_eq!(
        page.call("maint_registered", repo_args.clone())
            .as_array()
            .unwrap()
            .len(),
        1
    );
    page.call("maint_unregister", repo_args.clone());
    page.call("maint_status_acceleration", repo_args.clone());
    page.call(
        "maint_set_untracked_cache",
        json!({ "repoId": id, "enabled": true }),
    );
    let _ = page.try_call("maint_scalar_list", repo_args.clone());
    let directory = page.app.sandbox.path().join("reports");
    page.call(
        "maint_bugreport",
        json!({ "repoId": id, "directory": directory }),
    );

    page.call("sparse_set", json!({ "repoId": id, "entries": ["dir"] }));
    assert_eq!(
        page.call("sparse_state", repo_args.clone())["enabled"],
        true
    );
    page.call("sparse_add", json!({ "repoId": id, "entries": ["other"] }));
    page.call("sparse_reapply", repo_args.clone());
    page.call("sparse_disable", repo_args.clone());
    assert_eq!(
        page.call("sparse_folders", repo_args.clone())[0]["path"],
        "dir"
    );
    // Git deletes them with the directory: not without asking.
    repo.commit_file(".gitignore", "*.env\n", "ignore");
    repo.write("dir/secret.env", "x");
    let nothing = json!({ "repoId": id, "entries": [] });
    let told = page.call("sparse_preview", nothing.clone());
    assert_eq!(told["ignored"], json!(["dir/secret.env"]));
    assert_eq!(
        kind(&page, "sparse_set", nothing.clone()),
        "confirmationRequired"
    );
    assert!(repo.exists("dir/secret.env"));
    page.call(
        "sparse_set",
        json!({ "repoId": id, "entries": [], "confirmed": true }),
    );
    assert!(!repo.exists("dir/secret.env"));
    page.call("sparse_disable", repo_args.clone());
    let extent = page.call("sparse_clone_extent", repo_args.clone());
    assert_eq!(extent, json!({ "isShallow": false, "partial": [] }));

    let path = page.app.sandbox.path().join("shallow");
    let url = format!("file://{}", repo.path().display()).replace('\\', "/");
    let shallow = page.call(
        "repo_clone",
        json!({ "url": url, "path": path, "options": { "depth": 1 } }),
    );
    page.call(
        "sparse_deepen",
        json!({ "repoId": shallow, "amount": { "type": "unshallow" } }),
    );
}

/// With a stand-in for crontab: the schedule of the user is never touched.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn scheduled_maintenance() {
    use std::os::unix::fs::PermissionsExt;

    let scripts = tempfile::tempdir().unwrap();
    let crontab = scripts.path().join("crontab");
    let table = scripts.path().join("table");
    let script = format!(
        "#!/bin/sh\nif [ \"$1\" = -l ]; then cat '{0}' 2>/dev/null; else cat \"${{1:--}}\" > '{0}'; fi\n",
        table.display()
    );
    std::fs::write(&crontab, script).unwrap();
    std::fs::set_permissions(&crontab, std::fs::Permissions::from_mode(0o755)).unwrap();
    let scheduler = format!("crontab:{}", crontab.display());
    let page = Page::with(Options {
        git_env: vec![("GIT_TEST_MAINT_SCHEDULER".to_owned(), scheduler)],
        ..Options::default()
    })
    .await;
    let (_repo, id) = page.repo("r").await;
    page.call(
        "maint_start_schedule",
        json!({ "repoId": id, "scheduler": "crontab" }),
    );
    assert!(
        std::fs::read_to_string(&table)
            .unwrap()
            .contains("maintenance run")
    );
    page.call("maint_stop_schedule", json!({ "repoId": id }));
    assert!(
        !std::fs::read_to_string(&table)
            .unwrap()
            .contains("maintenance run")
    );
}
