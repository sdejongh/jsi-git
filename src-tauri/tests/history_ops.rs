//! Commands that create or rewrite history: each destructive one can be undone.

#![allow(clippy::unwrap_used)]

mod support;

use git_core::testkit::TestRepo;
use serde_json::{Value, json};
use support::page::{Page, observe};

fn kind(page: &Page, command: &str, args: Value) -> Value {
    page.try_call(command, args).unwrap_err()["kind"].clone()
}

#[tokio::test(flavor = "multi_thread")]
async fn commits() {
    let page = Page::new().await;
    let (repo, id) = page.repo("r").await;
    repo.write("a.txt", "staged\n");
    repo.stage_all();
    repo.write("a.txt", "not staged\n");
    let amend = json!({ "repoId": id, "options": { "message": "amended", "amend": true } });
    page.undone(&repo, "commit_create", amend, "amend");

    let commit = json!({ "repoId": id, "options": { "message": "second" } });
    page.undone(&repo, "commit_create", commit.clone(), "commit");
    let made = page.call("commit_create", commit);
    assert_eq!(made["oid"], repo.rev("HEAD"));
    repo.write("a.txt", "fix\n");
    repo.stage_all();
    page.call(
        "commit_fixup",
        json!({ "repoId": id, "target": "HEAD", "kind": { "type": "fixup" } }),
    );
    assert_eq!(repo.subjects("HEAD").last().unwrap(), "fixup! second");
    let recent = page.call("commit_recent_messages", json!({ "repoId": id }));
    assert!(!recent.as_array().unwrap().is_empty());
    assert_eq!(
        page.call("commit_prepared_message", json!({ "repoId": id })),
        Value::Null
    );
    page.call("commit_message_template", json!({ "repoId": id }));
    page.call("commit_signing_config", json!({ "repoId": id }));

    let empty = page.app.sandbox.repo("empty");
    let id = page.app.add(empty.path()).await;
    empty.write("a.txt", "one\n");
    empty.stage_all();
    let first = json!({ "repoId": id, "options": { "message": "first" } });
    page.undone(&empty, "commit_create", first, "commit");
}

/// Stops `main` in the middle of merging `theirs`.
async fn conflicting(page: &Page, name: &str) -> (TestRepo, jsi_git_app::ids::RepoId) {
    let (repo, id) = page.repo(name).await;
    repo.diverge();
    let result = page.call(
        "merge_run",
        json!({ "repoId": id, "revisions": ["theirs"] }),
    );
    assert_eq!(result["outcome"]["type"], "stopped");
    (repo, id)
}

#[tokio::test(flavor = "multi_thread")]
async fn merging_and_conflicts() {
    let page = Page::new().await;
    let (repo, id) = page.repo("r").await;
    repo.diverge();
    let args = json!({ "repoId": id, "revisions": ["theirs"] });
    let preview = page.call("merge_preview", args.clone());
    assert_eq!(preview["conflicts"][0]["path"], "file.txt");
    page.call("merge_default_message", args.clone());
    page.undone(&repo, "merge_run", args.clone(), "merge");
    page.call("merge_run", args);

    let list = page.call("conflict_list", json!({ "repoId": id }));
    assert_eq!(list[0]["path"], "file.txt");
    let file = json!({ "repoId": id, "path": "file.txt" });
    let detail = page.call("conflict_read", file.clone());
    let version = page.call(
        "conflict_read_version",
        json!({ "repoId": id, "path": "file.txt", "side": "theirs" }),
    );
    assert_eq!(
        version.as_array().unwrap().len(),
        "first\nother side\nlast\n".len()
    );

    let side = json!({ "repoId": id, "paths": ["file.txt"], "side": "theirs" });
    page.undone(
        &repo,
        "conflict_resolve_with_side",
        side.clone(),
        "conflictResolve",
    );
    let regions = json!({ "repoId": id, "path": "file.txt",
        "fingerprint": detail["fingerprint"], "choices": [{ "type": "oursThenTheirs" }] });
    page.undone(
        &repo,
        "conflict_resolve_regions",
        regions,
        "conflictResolve",
    );
    let detail = page.call("conflict_read", file);
    let text = json!({ "repoId": id, "path": "file.txt",
        "fingerprint": detail["fingerprint"], "text": "by hand\n", "resolved": true });
    page.undone(&repo, "conflict_resolve_with_text", text, "conflictResolve");

    repo.write("file.txt", "edited outside\n");
    let paths = json!({ "repoId": id, "paths": ["file.txt"], "allowMarkers": false });
    page.undone(
        &repo,
        "conflict_mark_resolved",
        paths.clone(),
        "conflictMarkResolved",
    );
    page.call("conflict_mark_resolved", paths);
    page.call(
        "conflict_mark_unresolved",
        json!({ "repoId": id, "paths": ["file.txt"] }),
    );
    repo.write("file.txt", "half done\n");
    let restore = json!({ "repoId": id, "paths": ["file.txt"] });
    page.undone(&repo, "conflict_restore", restore, "conflictRestore");

    // A tool that takes their side.
    repo.run(&[
        "config",
        "mergetool.fake.cmd",
        "cat \"$REMOTE\" > \"$MERGED\"",
    ]);
    repo.run(&["config", "mergetool.fake.trustExitCode", "true"]);
    let tool = json!({ "repoId": id, "path": "file.txt", "tool": "fake", "opId": "tool" });
    page.undone(&repo, "conflict_run_merge_tool", tool, "conflictMergeTool");
    page.call("conflict_merge_tools", json!({ "repoId": id }));
    page.call(
        "conflict_set_rerere_enabled",
        json!({ "repoId": id, "enabled": true, "autoUpdate": false }),
    );
    let rerere = page.call("conflict_rerere_status", json!({ "repoId": id }));
    assert_eq!(rerere["isEnabled"], true);
    page.call(
        "conflict_forget_resolutions",
        json!({ "repoId": id, "paths": ["file.txt"] }),
    );

    page.undone(&repo, "merge_abort", json!({ "repoId": id }), "mergeAbort");
    page.call("conflict_resolve_with_side", side);
    page.undone(
        &repo,
        "merge_continue",
        json!({ "repoId": id }),
        "mergeContinue",
    );

    let (other, other_id) = conflicting(&page, "quit").await;
    page.call("merge_quit", json!({ "repoId": other_id }));
    assert!(!other.path().join(".git/MERGE_HEAD").exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn rebasing() {
    let page = Page::new().await;
    let (repo, id) = page.repo("r").await;
    repo.diverge();
    repo.switch("theirs");
    repo.commit_file("other.txt", "more\n", "more");
    let target = json!({ "repoId": id, "target": { "upstream": "main" } });
    page.undone(&repo, "rebase_run", target.clone(), "rebase");
    let result = page.call("rebase_run", target);
    assert_eq!(result["outcome"]["type"], "stopped");
    let state = page.call("rebase_state", json!({ "repoId": id }));
    assert_eq!(state["branch"], "theirs");
    page.call(
        "rebase_edit_todo",
        json!({ "repoId": id, "steps": state["todo"] }),
    );

    let repo_args = json!({ "repoId": id });
    page.undone(&repo, "rebase_skip", repo_args.clone(), "rebaseSkip");
    page.undone(&repo, "rebase_abort", repo_args.clone(), "rebaseAbort");
    repo.write("file.txt", "resolved\n");
    repo.stage_all();
    page.undone(
        &repo,
        "rebase_continue",
        repo_args.clone(),
        "rebaseContinue",
    );
    page.call("rebase_quit", repo_args.clone());
    repo.run(&["switch", "--quiet", "--force", "theirs"]);

    // Interactively, dropping the last commit.
    let target = json!({ "upstream": "HEAD~1" });
    let plan = page.call("rebase_plan", json!({ "repoId": id, "target": target }));
    assert_eq!(plan["steps"].as_array().unwrap().len(), 1);
    let worktrees = page.call("worktree_list", repo_args.clone());
    assert_eq!(worktrees.as_array().unwrap().len(), 1);
    let steps = json!([{ "type": "drop", "commit": plan["steps"][0]["commit"] }]);
    let start = json!({ "repoId": id, "target": target, "head": plan["head"], "steps": steps });
    page.undone(&repo, "rebase_start", start, "rebase");

    page.call(
        "rebase_range_diff",
        json!({ "repoId": id,
            "old": { "from": "main", "to": "theirs", "symmetric": false },
            "new": { "from": "main", "to": "theirs", "symmetric": false } }),
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn picking_and_reverting() {
    let page = Page::new().await;
    let (repo, id) = page.repo("r").await;
    repo.diverge();
    let revert = json!({ "repoId": id, "source": { "type": "commits", "revisions": ["HEAD"] } });
    page.undone(&repo, "pick_revert", revert, "revert");
    let pick = json!({ "repoId": id, "source": { "type": "commits", "revisions": ["theirs"] } });
    page.undone(&repo, "pick_run", pick.clone(), "cherryPick");
    page.call("pick_run", pick.clone());

    let repo_args = json!({ "repoId": id });
    page.undone(&repo, "pick_skip", repo_args.clone(), "pickSkip");
    page.undone(&repo, "pick_abort", repo_args.clone(), "pickAbort");
    repo.write("file.txt", "resolved\n");
    repo.stage_all();
    page.undone(&repo, "pick_continue", repo_args.clone(), "pickContinue");
    page.call("pick_quit", repo_args);
}

#[tokio::test(flavor = "multi_thread")]
async fn mailed_patches() {
    let page = Page::new().await;
    let (repo, id) = page.repo("r").await;
    repo.diverge();
    let directory = page.app.sandbox.path().join("patches");
    let selection = json!({ "type": "last", "revision": "theirs", "count": 1 });
    let files = page.call(
        "patch_format",
        json!({ "repoId": id, "selection": selection, "directory": directory }),
    );
    let source = json!({ "type": "files", "paths": files });
    let am = json!({ "repoId": id, "source": source, "options": { "threeWay": true } });
    page.undone(&repo, "am_apply", am.clone(), "am");
    let result = page.call("am_apply", am);
    assert_eq!(result["type"], "stopped");

    let repo_args = json!({ "repoId": id });
    page.undone(&repo, "am_skip", repo_args.clone(), "amSkip");
    page.undone(&repo, "am_abort", repo_args.clone(), "amAbort");
    repo.write("file.txt", "resolved\n");
    repo.stage_all();
    page.undone(&repo, "am_continue", repo_args.clone(), "amContinue");
    page.call("am_quit", repo_args);
}

#[tokio::test(flavor = "multi_thread")]
async fn patches_and_bundles() {
    let page = Page::new().await;
    let (repo, id) = page.repo("r").await;
    repo.commit_file(".gitignore", "*.log\n", "ignore");
    repo.write("build.log", "one\n");
    let patch = "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two\n\
                 diff --git a/build.log b/build.log\n--- a/build.log\n+++ b/build.log\n\
                 @@ -1 +1 @@\n-one\n+patched\n";
    let source = json!({ "type": "text", "content": patch });
    let args = json!({ "repoId": id, "source": source });
    assert_eq!(page.call("patch_check", args.clone())["applies"], true);
    assert_eq!(page.call("patch_apply", args), "applied");
    assert_eq!(repo.read("build.log"), b"patched\n");
    let outcome = page.call("undo_undo", json!({ "repoId": id, "force": false }));
    assert_eq!(outcome["type"], "done");
    assert_eq!(repo.read("a.txt"), b"one\n");
    assert_eq!(
        repo.read("build.log"),
        b"one\n",
        "even though it is ignored"
    );

    let series = page.app.sandbox.path().join("quilt");
    std::fs::create_dir_all(&series).unwrap();
    std::fs::write(series.join("series"), "one.patch\n").unwrap();
    let mail = "From: Ann <ann@example.com>\nSubject: quilted\n\n---\n\
                diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two\n";
    std::fs::write(series.join("one.patch"), mail).unwrap();
    let quilt = json!({ "repoId": id, "options": { "patches": series } });
    page.undone(&repo, "patch_quiltimport", quilt, "quiltImport");

    let file = page.app.sandbox.path().join("all.bundle");
    repo.run(&["branch", "old", "HEAD~1"]);
    let create = json!({ "repoId": id, "file": file, "content": { "all": true } });
    page.call("bundle_create", create.clone());
    assert_eq!(kind(&page, "bundle_create", create), "confirmationRequired");
    let info = page.call("bundle_verify", json!({ "repoId": id, "file": file }));
    assert_eq!(info["isUsable"], true);
    let refspec =
        json!([{ "source": "refs/heads/main", "destination": "refs/heads/old", "force": true }]);
    let fetch = json!({ "repoId": id, "file": file, "refspecs": refspec });
    page.undone(&repo, "bundle_fetch", fetch, "bundleFetch");
}

#[tokio::test(flavor = "multi_thread")]
async fn rewriting_and_purging() {
    let page = Page::new().await;
    let (repo, id) = page.repo("r").await;
    repo.commit_file("secret.txt", "s3cr3t-token-value\n", "secret");
    repo.commit_file("c.txt", "c\n", "third");
    repo.run(&["tag", "-a", "-m", "v1", "v1"]);
    let linked = page.app.sandbox.path().join("linked");
    repo.run(&[
        "worktree",
        "add",
        "--quiet",
        "-b",
        "side",
        linked.to_str().unwrap(),
    ]);
    let linked_repo = page.app.sandbox.at(linked.clone());

    let rewrite = json!({ "type": "filterHistory",
        "filter": { "replaceText": [{ "find": "s3cr3t-token-value" }] } });
    let planned = page.call("rewrite_plan", json!({ "repoId": id, "rewrite": rewrite }));
    assert_eq!(planned["type"], "ready", "{planned}");
    let before = (observe(&repo), observe(&linked_repo));
    let execute = json!({ "repoId": id, "rewrite": rewrite, "plan": planned["plan"] });
    let done = page.call("rewrite_execute", execute.clone());
    assert_eq!(done["type"], "done", "{done}");
    assert_eq!(linked_repo.read("secret.txt"), b"***REMOVED***\n");

    // The other worktrees first: their branches cannot move from here.
    let linked_id = page.app.add(&linked).await;
    for repo_id in [&linked_id, &id] {
        let undo = json!({ "repoId": repo_id, "force": false });
        let outcome = page.call("undo_undo", undo);
        assert_eq!(outcome["type"], "done", "{outcome}");
    }
    assert_eq!((observe(&repo), observe(&linked_repo)), before);

    page.call("rewrite_execute", execute);
    let old: Vec<Value> = done["outcome"]["commits"]
        .as_array()
        .unwrap()
        .iter()
        .map(|mapping| mapping["old"].clone())
        .collect();
    let purge = json!({ "repoId": id, "old": old });
    assert_eq!(
        kind(&page, "rewrite_purge", purge.clone()),
        "confirmationRequired"
    );
    let impact = page.call("rewrite_purge_impact", purge);
    assert!(impact["restorePoints"].as_u64().unwrap() > 0);
    let purge = json!({ "repoId": id, "old": old, "confirmed": true });
    let outcome = page.call("rewrite_purge", purge);
    assert_eq!(outcome["remaining"], json!([]), "{outcome}");
    assert_eq!(repo.run(&["for-each-ref", "refs/jsi-git"]), "");
    let history = page.call("undo_state", json!({ "repoId": id }));
    assert_eq!(history["entries"], json!([]));
    assert!(!page.app.everything_sent().contains("s3cr3t-token-value"));
}

#[tokio::test(flavor = "multi_thread")]
async fn notes_and_replacements() {
    let page = Page::new().await;
    let (repo, id) = page.repo("r").await;
    let first = repo.rev("HEAD");
    repo.commit_file("a.txt", "two\n", "second");
    let set = json!({ "repoId": id, "object": "HEAD", "text": "one" });
    page.call("notes_set", set);
    assert_eq!(
        page.call("notes_list", json!({ "repoId": id }))
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let set = json!({ "repoId": id, "object": "HEAD", "text": "two" });
    page.undone(&repo, "notes_set", set, "notesSet");
    let append = json!({ "repoId": id, "object": "HEAD", "text": "more" });
    page.undone(&repo, "notes_append", append, "notesAppend");
    let remove = json!({ "repoId": id, "object": "HEAD" });
    page.undone(&repo, "notes_remove", remove, "notesRemove");
    page.call(
        "notes_set",
        json!({ "repoId": id, "object": first, "text": "old" }),
    );
    let copy = json!({ "repoId": id, "from": first, "to": "HEAD", "force": true });
    page.undone(&repo, "notes_copy", copy, "notesCopy");
    // A note on an object that does not exist.
    let tree = repo.run_with_stdin(&["hash-object", "-w", "--stdin"], b"gone\n");
    let tree = tree.trim();
    repo.run(&["notes", "add", "-m", "lost", tree]);
    let object = repo
        .path()
        .join(".git/objects")
        .join(&tree[..2])
        .join(&tree[2..]);
    std::fs::remove_file(object).unwrap();
    page.undone(&repo, "notes_prune", json!({ "repoId": id }), "notesPrune");

    repo.run(&["notes", "--ref=other", "add", "-m", "theirs", "HEAD"]);
    let merge = json!({ "repoId": id, "source": "refs/notes/other", "strategy": "theirs" });
    page.undone(&repo, "notes_merge", merge.clone(), "notesMerge");
    let manual = json!({ "repoId": id, "source": "refs/notes/other", "strategy": "manual" });
    let conflicts = page.call("notes_merge", manual);
    assert_eq!(conflicts.as_array().unwrap().len(), 1);
    assert_eq!(
        kind(&page, "notes_abort_merge", json!({ "repoId": id })),
        "confirmationRequired"
    );
    page.call(
        "notes_resolve_conflict",
        json!({ "repoId": id, "object": conflicts[0]["object"], "content": "both" }),
    );
    let pending = page.call("notes_merge_conflicts", json!({ "repoId": id }));
    assert_eq!(pending[0]["content"], "both");
    page.undone(
        &repo,
        "notes_commit_merge",
        json!({ "repoId": id }),
        "notesMerge",
    );
    page.call("notes_namespaces", json!({ "repoId": id }));
    page.call("notes_show", json!({ "repoId": id, "object": "HEAD" }));

    let create = json!({ "repoId": id, "object": "HEAD", "replacement": first, "force": false });
    page.undone(&repo, "replace_create", create.clone(), "replaceCreate");
    page.call("replace_create", create);
    assert_eq!(
        page.call("replace_list", json!({ "repoId": id }))
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let graft = json!({ "repoId": id, "commit": "HEAD", "parents": [], "force": true });
    page.undone(&repo, "replace_graft", graft, "replaceGraft");
    let content = repo.run(&["--no-replace-objects", "cat-file", "commit", "HEAD"]);
    let content = content.replace("second", "edited");
    let edit = json!({ "repoId": id, "object": "HEAD", "content": content, "force": true });
    page.undone(&repo, "replace_edit", edit, "replaceEdit");
    let delete = json!({ "repoId": id, "original": repo.rev("HEAD") });
    page.undone(&repo, "replace_delete", delete, "replaceDelete");
    repo.run(&["replace", "--delete", &repo.rev("HEAD")]);
    repo.write(".git/info/grafts", format!("{}\n", repo.rev("HEAD")));
    let grafts = json!({ "repoId": id });
    page.undone(
        &repo,
        "replace_convert_grafts",
        grafts,
        "replaceConvertGrafts",
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn refs_and_streams() {
    let page = Page::new().await;
    let (repo, id) = page.repo("r").await;
    repo.run(&["branch", "other"]);
    repo.commit_file("a.txt", "two\n", "second");

    let update = json!({ "repoId": id, "name": "refs/heads/other", "target": "HEAD" });
    page.undone(&repo, "plumbing_update_ref", update, "updateRef");
    let delete = json!({ "repoId": id, "name": "refs/heads/other" });
    page.undone(&repo, "plumbing_delete_ref", delete, "deleteRef");
    let set = json!({ "repoId": id, "name": "HEAD", "target": "refs/heads/other" });
    page.undone(&repo, "plumbing_set_symbolic_ref", set, "setSymbolicRef");
    repo.run(&["symbolic-ref", "refs/remotes/o/HEAD", "refs/heads/main"]);
    // Restore points do not record symbolic refs.
    let delete = json!({ "repoId": id, "name": "refs/remotes/o/HEAD" });
    let set = json!({ "repoId": id, "name": "refs/remotes/o/HEAD", "target": "refs/heads/other" });
    let update = json!({ "repoId": id, "name": "refs/remotes/o/HEAD", "target": "HEAD" });
    for (command, args) in [
        ("plumbing_delete_symbolic_ref", &delete),
        ("plumbing_set_symbolic_ref", &set),
        ("plumbing_update_ref", &update),
        ("plumbing_delete_ref", &delete),
    ] {
        assert_eq!(
            kind(&page, command, args.clone()),
            "confirmationRequired",
            "{command}"
        );
    }
    let mut delete = delete;
    delete["confirmed"] = json!(true);
    page.call("plumbing_delete_symbolic_ref", delete);

    let head = json!({ "repoId": id, "revision": "HEAD" });
    assert_eq!(
        page.call("plumbing_evaluate", head.clone())["kind"],
        "commit"
    );
    let text = page.call("plumbing_object_text", head.clone());
    assert!(text.as_str().unwrap().starts_with("tree "));
    page.call("plumbing_object", head);
    page.call("plumbing_refs", json!({ "repoId": id, "patterns": [] }));
    page.call(
        "plumbing_index_entries",
        json!({ "repoId": id, "paths": [] }),
    );
    page.call(
        "plumbing_symbolic_ref",
        json!({ "repoId": id, "name": "HEAD" }),
    );
    assert_eq!(
        page.call("plumbing_ref_format", json!({ "repoId": id })),
        "files"
    );

    let stream = page.app.sandbox.path().join("stream");
    let data = format!("reset refs/heads/other\nfrom {}\n\n", repo.rev("HEAD"));
    std::fs::write(&stream, data).unwrap();
    let import = json!({ "repoId": id, "file": stream, "force": true });
    page.undone(&repo, "interop_fast_import", import, "fastImport");
    let export = page.app.sandbox.path().join("export");
    page.call(
        "interop_fast_export",
        json!({ "repoId": id, "file": export }),
    );
    page.call("interop_components", json!({ "repoId": id }));

    // Nothing that only restore points hold, although their commits are unreachable.
    let lost = page.call("reflog_lost_commits", json!({ "repoId": id }));
    assert!(!lost.to_string().contains("restore point"), "{lost}");
    let lost = page.call("reflog_lost_commits", json!({ "repoId": id, "limit": 1 }));
    assert!(lost.as_array().unwrap().len() <= 1);

    let statistics = page.call("repo_statistics", json!({ "repoId": id }));
    assert_eq!(statistics["commitCount"], 2);
    assert!(statistics["sizeBytes"].as_u64().unwrap() > 0);
    assert_eq!(statistics["identity"]["name"]["value"], "Test User");
}
