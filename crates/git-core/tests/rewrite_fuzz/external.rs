//! Comparison with other tools, on request because they are slow: `git filter-repo`,
//! `git filter-branch`, and `git rebase` for a dropped commit.
//!
//! They lose what the engine keeps, such as unusual headers, so only the files, the people, the
//! messages and the shape of the history are compared.

use std::{
    collections::{BTreeMap, HashMap},
    ffi::OsString,
    fs,
    os::unix::ffi::OsStringExt,
    path::Path,
    process::{Command, Output},
};

use git_core::{
    rewrite::{
        EmptiedCommits, PlanResult, Rewrite, RewriteOptions, RewriteRefusal, RewriteResult,
        RewriteScope, execute, plan,
    },
    testkit::TestRepo,
};
use sha1::Digest as _;

use crate::{
    Tally,
    reference::{Directory, Edit, Filter, Remove},
    state,
    world::World,
};

pub async fn compare(
    world: &World,
    repo: &TestRepo,
    (filter, edit): (&Filter, Option<&Edit>),
    rewrite: &Rewrite,
    context: &str,
    tally: &mut Tally,
) {
    let filter_repo = std::env::var_os("JSI_GIT_FILTER_REPO");
    if std::env::var_os("JSI_GIT_FUZZ_TOOLS").is_none() && filter_repo.is_none() {
        return;
    }
    if let Some(Edit::Drop(commit)) = edit {
        if world.is_linear() && !world.commits[commit].parents.is_empty() {
            compare_rebase(repo, commit, rewrite, context, tally).await;
        }
        return;
    }
    if edit.is_some() {
        return;
    }
    // The engine removes the symbolic links that lose their whole target. Others make them empty,
    // which git cannot check out.
    let loses_target = |id: &String| {
        let target = String::from_utf8_lossy(world.store.data(id)).into_owned();
        let replace = |text: String, (old, new): &(&str, Option<&str>)| {
            text.replace(old, new.unwrap_or("***REMOVED***"))
        };
        !target.is_empty() && filter.replace.iter().fold(target, replace).is_empty()
    };
    let mut files = world.commits.values().flat_map(|commit| &commit.files);
    if files.any(|(_, (mode, id))| *mode == "120000" && loses_target(id)) {
        return;
    }
    // Other tools also drop those, once what they follow is gone.
    let has_empty_commits = world
        .commits
        .values()
        .any(|commit| match &commit.parents[..] {
            [] => commit.files.is_empty(),
            [parent] => commit.files == world.commits[parent].files,
            _ => false,
        });
    // `git filter-repo` then ignores the change, and so keeps the small version of the file.
    let mut sizes: BTreeMap<&Vec<u8>, bool> = BTreeMap::new();
    let mut files = world.commits.values().flat_map(|commit| &commit.files);
    let crosses_limit = filter.larger_than.is_some_and(|limit| {
        files.any(|(path, (mode, id))| {
            let is_large = mode != &"160000" && world.store.data(id).len() as u64 > limit;
            *sizes.entry(path).or_insert(is_large) != is_large
        })
    });
    for drops in [true, false] {
        // `git filter-repo` keeps the commits that only delete a large file that it removed.
        if drops && (has_empty_commits || filter.larger_than.is_some()) {
            continue;
        }
        if let Some(program) = &filter_repo
            && !world.store.sha256
            && !world.reftable
            && !crosses_limit
            && let Some(arguments) = filter_repo_arguments(filter, drops, repo)
        {
            let other = prepare(repo, "filter-repo");
            let output = Command::new("python3")
                .args(["-I".into(), program.clone()])
                .args(arguments)
                .current_dir(other.path())
                .envs(repo.sandbox().env())
                .output()
                .unwrap();
            assert!(output.status.success(), "{output:?}\n{context}");
            check(repo, &other, rewrite, drops, context).await;
            tally.add(format!("same as filter-repo, drops {drops}"));
        }
        if !drops && let Some(script) = filter_branch_script(filter) {
            let other = prepare(repo, "filter-branch");
            let output = filter_branch(&other, &script);
            if output.status.success() {
                check(repo, &other, rewrite, drops, context).await;
                tally.add("same as filter-branch");
            } else {
                // It refuses people without name.
                let error = String::from_utf8_lossy(&output.stderr);
                assert!(error.contains("ident name"), "{error}\n{context}");
                tally.add("filter-branch failed");
            }
        }
    }
}

/// A copy on a branch, without the refs that the engine leaves alone.
fn prepare(repo: &TestRepo, name: &str) -> TestRepo {
    let path = repo.sandbox().path().join(name);
    let _ = fs::remove_dir_all(&path);
    let status = Command::new("cp")
        .arg("-a")
        .arg(repo.path())
        .arg(&path)
        .status()
        .unwrap();
    assert!(status.success());
    let copy = repo.sandbox().at(path);
    // They change what other tools see.
    let _ = fs::remove_file(copy.path().join(".git/info/grafts"));
    for name in state::read_refs(&copy).into_keys() {
        if ["refs/replace/", "refs/notes/", "refs/stash"]
            .iter()
            .any(|start| name.starts_with(start))
        {
            copy.run(&["update-ref", "-d", &name]);
        }
    }
    copy.run(&["symbolic-ref", "HEAD", "refs/heads/main"]);
    copy.run(&["reset", "--hard", "-q"]);
    for name in ["refs/remotes/origin/main", "refs/custom/keep"] {
        copy.run(&["update-ref", "-d", name]);
    }
    copy
}

async fn check(repo: &TestRepo, other: &TestRepo, rewrite: &Rewrite, drops: bool, context: &str) {
    let ours = prepare(repo, "engine");
    let options = RewriteOptions {
        scope: Some(RewriteScope::BranchesAndTags),
        emptied: Some(if drops {
            EmptiedCommits::Drop
        } else {
            EmptiedCommits::Keep
        }),
        ..RewriteOptions::default()
    };
    let git = ours.git().await;
    match plan(&git, rewrite, &options).await.unwrap() {
        PlanResult::Ready { plan } => {
            let result = execute(&git, rewrite, &options, &plan).await.unwrap();
            assert!(
                matches!(result, RewriteResult::Done { .. }),
                "{result:?}\n{context}"
            );
        }
        PlanResult::Refused {
            reason: RewriteRefusal::NothingChanges,
        } => {}
        PlanResult::Refused {
            reason: RewriteRefusal::NothingLeft { name },
        } => {
            let refs = state::read_refs(other);
            if refs.contains_key(&name) {
                show([repo, other]);
            }
            assert!(!refs.contains_key(&name), "{name} is left: {context}");
            return;
        }
        PlanResult::Refused { reason } => panic!("{reason:?}\n{context}"),
    }
    let copy = ours;
    let (ours, theirs) = (summary(&copy), summary(other));
    if ours != theirs {
        show([repo, &copy, other]);
    }
    assert_eq!(ours, theirs, "{context}");
}

fn show<const N: usize>(repos: [&TestRepo; N]) {
    for repo in repos {
        let format = "--format=%h [%p]%d %an <%ae> %ad, %cn <%ce> %cd: %s %T";
        let log = [
            "log",
            "--branches",
            "--tags",
            "--topo-order",
            "--raw",
            "--date=raw",
            format,
        ];
        eprintln!("=====\n{}", repo.run(&log));
    }
}

/// What each ref designates, in a form that does not depend on what tools add or lose.
fn summary(repo: &TestRepo) -> BTreeMap<String, String> {
    let objects = state::objects(repo);
    let mut known = HashMap::new();
    let refs = state::read_refs(repo).into_iter();
    refs.filter(|(name, _)| name.starts_with("refs/heads/") || name.starts_with("refs/tags/"))
        .map(|(name, id)| (name, describe(&objects, &id, &mut known)))
        .collect()
}

fn describe(
    objects: &HashMap<String, (String, Vec<u8>)>,
    id: &str,
    known: &mut HashMap<String, String>,
) -> String {
    if let Some(found) = known.get(id) {
        return found.clone();
    }
    let (kind, data) = &objects[id];
    if kind == "blob" || kind == "tree" {
        return id.to_owned();
    }
    let end = data.windows(2).position(|pair| pair == b"\n\n").unwrap();
    let is_latin1 = data[..end].windows(10).any(|part| part == b"ISO-8859-1");
    let mut summary = Vec::new();
    for line in data[..end].split(|byte| *byte == b'\n') {
        let space = line.iter().position(|byte| *byte == b' ').unwrap();
        let (name, value) = (&line[..space], &line[space + 1..]);
        match name {
            b"parent" | b"object" => {
                let parent = std::str::from_utf8(value).unwrap();
                summary.extend(describe(objects, parent, known).bytes());
            }
            b"author" | b"committer" | b"tagger" => summary.extend(person(&utf8(value, is_latin1))),
            b"encoding" => continue,
            _ => summary.extend(value),
        }
        summary.push(b'\n');
    }
    summary.extend(utf8(&data[end..], is_latin1));
    let hash = sha1::Sha1::digest(&summary);
    let hash: String = hash.iter().map(|byte| format!("{byte:02x}")).collect();
    known.insert(id.to_owned(), hash.clone());
    hash
}

fn utf8(data: &[u8], is_latin1: bool) -> Vec<u8> {
    if !is_latin1 {
        return data.to_vec();
    }
    data.iter()
        .map(|byte| *byte as char)
        .collect::<String>()
        .into_bytes()
}

/// Git removes some characters at both ends of names.
fn person(value: &[u8]) -> Vec<u8> {
    let start = value.iter().position(|byte| *byte == b'<').unwrap();
    let is_removed = |byte: &u8| *byte <= b' ' || b".,:;<>\"\\'".contains(byte);
    let name = &value[..start];
    let first = name
        .iter()
        .position(|byte| !is_removed(byte))
        .unwrap_or(name.len());
    let last = name
        .iter()
        .rposition(|byte| !is_removed(byte))
        .map_or(first, |last| last + 1);
    let rest = String::from_utf8_lossy(&value[start..]).replace("-0000", "+0000");
    [&name[first..last], rest.as_bytes()].concat()
}

fn filter_repo_arguments(filter: &Filter, drops: bool, repo: &TestRepo) -> Option<Vec<OsString>> {
    if !filter.remove.is_empty() && filter.directory.is_some() {
        return None;
    }
    let file = |name: &str, content: String| {
        let path = repo.sandbox().path().join(name);
        fs::write(&path, content).unwrap();
        path.into_os_string()
    };
    let when = if drops { "auto" } else { "never" };
    let mut arguments: Vec<OsString> = [
        "--force",
        "--quiet",
        "--prune-empty",
        when,
        "--prune-degenerate",
        when,
    ]
    .map(OsString::from)
    .to_vec();
    // In one word: a path can start with a dash.
    let mut add = |name: &str, value: OsString| {
        let mut argument = OsString::from(format!("{name}="));
        argument.push(value);
        arguments.push(argument);
    };
    for remove in &filter.remove {
        match remove {
            Remove::Path(path) => add("--path", OsString::from_vec(path.clone())),
            Remove::Glob(glob, _) => {
                let regex = match *glob {
                    "*.log" => r"(^|/)[^/]*\.log(/|$)",
                    "b" => "(^|/)b(/|$)",
                    "/dir*/" => "^dir[^/]*/",
                    "dir/**/a.txt" => r"^dir/(.*/)?a\.txt(/|$)",
                    "*/?" => "^[^/]+/[^/](/|$)",
                    other => panic!("{other}"),
                };
                add("--path-regex", regex.into());
            }
        }
    }
    if let Some(limit) = filter.larger_than {
        add("--strip-blobs-bigger-than", limit.to_string().into());
    }
    match &filter.directory {
        None => {}
        Some(Directory::Extract(path)) => {
            add("--subdirectory-filter", OsString::from_vec(path.clone()));
        }
        Some(Directory::MoveInto(path)) => {
            add("--to-subdirectory-filter", OsString::from_vec(path.clone()));
        }
    }
    if !filter.replace.is_empty() {
        let mut rules = String::new();
        for (find, new) in &filter.replace {
            let new = new.unwrap_or("***REMOVED***");
            if new.contains('\n') {
                return None;
            }
            rules.push_str(&format!("literal:{find}==>{new}\n"));
        }
        let rules = file("rules", rules);
        add("--replace-text", rules.clone());
        add("--replace-message", rules);
    }
    if !filter.people.is_empty() {
        let mut map = String::new();
        let mut emails = Vec::new();
        for person in &filter.people {
            let email = person.email?.to_lowercase();
            if emails.contains(&email) {
                return None;
            }
            let new_name = person.new_name.unwrap_or_default();
            let new_email = person
                .new_email
                .map(|email| format!("<{email}>"))
                .unwrap_or_default();
            let name = person.name.unwrap_or_default();
            map.push_str(&format!("{new_name} {new_email} {name} <{email}>\n"));
            emails.push(email);
        }
        add("--mailmap", file("mailmap", map));
    }
    if !filter.remove.is_empty() {
        arguments.push("--invert-paths".into());
    }
    Some(arguments)
}

/// What the index filter does, if it is only about paths.
fn filter_branch_script(filter: &Filter) -> Option<Vec<u8>> {
    if filter.larger_than.is_some() || !filter.replace.is_empty() || !filter.people.is_empty() {
        return None;
    }
    let mut script = Vec::new();
    let quoted = |path: &[u8]| {
        assert!(!path.contains(&b'\''));
        path.to_vec()
    };
    for remove in &filter.remove {
        let Remove::Path(path) = remove else {
            return None;
        };
        script.extend_from_slice(b"git rm -r -f -q --cached --ignore-unmatch -- ':(top,literal)");
        script.extend(quoted(path));
        script.extend_from_slice(b"'\n");
    }
    match &filter.directory {
        None => {}
        Some(Directory::Extract(_)) => return None,
        Some(Directory::MoveInto(path)) => {
            script.extend_from_slice(
                b"tree=$(git write-tree) && git read-tree --empty\n\
                  test \"$(git cat-file -s $tree)\" = 0 || git read-tree --prefix='",
            );
            script.extend(quoted(path));
            script.extend_from_slice(b"/' $tree\n");
        }
    }
    Some(script)
}

fn filter_branch(repo: &TestRepo, script: &[u8]) -> Output {
    let run = |program: &str, directory: &Path| {
        let mut command = Command::new(program);
        command
            .current_dir(directory)
            .envs(repo.sandbox().env())
            .env("LC_ALL", "C")
            .env("FILTER_BRANCH_SQUELCH_WARNING", "1");
        command
    };
    run("git", repo.path())
        .args(["filter-branch", "-f", "--index-filter"])
        .arg(OsString::from_vec(script.to_vec()))
        .args(["--tag-name-filter", "cat", "--", "--branches", "--tags"])
        .output()
        .unwrap()
}

/// Dropping a commit is what `git rebase --onto` does, when there are no merges.
async fn compare_rebase(
    repo: &TestRepo,
    commit: &str,
    rewrite: &Rewrite,
    context: &str,
    tally: &mut Tally,
) {
    let other = prepare(repo, "rebase");
    let status = other.try_run(&[
        "-c",
        "merge.directoryRenames=false",
        "rebase",
        "-q",
        "--empty=keep",
        "--no-ff",
        "--onto",
        &format!("{commit}^"),
        commit,
        "main",
    ]);
    let has_conflict = !other.run(&["ls-files", "-u"]).is_empty();
    if status.code != 0 && !has_conflict {
        return tally.add("rebase failed");
    }
    let ours = prepare(repo, "engine");
    let git = ours.git().await;
    let options = RewriteOptions::default();
    match plan(&git, rewrite, &options).await.unwrap() {
        PlanResult::Ready { plan } => {
            assert!(
                !has_conflict,
                "rebase has a conflict: {status:?}\n{context}"
            );
            execute(&git, rewrite, &options, &plan).await.unwrap();
            let log = ["log", "--format=%T %ad", "--date=raw", "main"];
            assert_eq!(ours.run(&log), other.run(&log), "{context}");
            tally.add("same as rebase");
        }
        PlanResult::Refused {
            reason: RewriteRefusal::Conflict { commit, .. },
        } => {
            assert!(
                has_conflict,
                "rebase has no conflict at {commit}: {context}"
            );
            assert_eq!(other.rev("REBASE_HEAD"), commit, "{context}");
            tally.add("same conflict as rebase");
        }
        PlanResult::Refused {
            reason: RewriteRefusal::NotInScope { .. },
        } => {}
        PlanResult::Refused { reason } => panic!("{reason:?}\n{context}"),
    }
}
