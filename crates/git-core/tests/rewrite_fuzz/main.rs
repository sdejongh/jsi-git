//! Rewrites random repositories, and compares the result with a reference.
//!
//! See `docs/DEVELOPMENT.md` to run it for longer, or against `git filter-repo`.
#![allow(clippy::unwrap_used)]

mod around;
#[cfg(unix)]
#[allow(clippy::disallowed_methods)] // Runs itself, to be killed.
mod attack;
#[cfg(unix)]
#[allow(clippy::disallowed_methods)] // Independent from the runner on purpose.
mod external;
mod random;
mod reference;
mod state;
mod world;

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
};

use git_core::{
    RepoPath,
    rewrite::{
        CommitChange, CommitDate, CommitMetadata, CommitPart, DirectoryChange, EmptiedCommits,
        HistoryFilter, Identity, IdentityChange, PathGlob, PathPattern, PlanResult, Rewrite,
        RewriteOptions, RewriteRefusal, RewriteResult, RewriteScope, Secret, TextReplacement,
        execute, plan, purge,
    },
    testkit::{Sandbox, TestRepo},
    undo::{self, SnapshotRequest, UndoOutcome},
    validate::{FullRefName, Revision},
};
use random::Random;
use reference::{Directory, Edit, Expected, Filter, Person, Refusal, Remove};
use state::{OnDisk, Visible};
use world::{File, Files, Head, LARGE, Profile, SECRET, World};

/// How each comparison ended, to know what was really tested.
#[derive(Default, Debug)]
pub struct Tally(BTreeMap<String, usize>);

impl Tally {
    pub fn add(&mut self, what: impl Into<String>) {
        *self.0.entry(what.into()).or_default() += 1;
    }
}

fn last_name(path: &[u8]) -> &[u8] {
    path.rsplit(|byte| *byte == b'/').next().unwrap()
}

fn random_filter(random: &mut Random, world: &World) -> Filter {
    let mut filter = Filter::default();
    let all: BTreeSet<Vec<u8>> = world
        .commits
        .values()
        .flat_map(|commit| commit.files.keys().cloned())
        .collect();
    let all: Vec<Vec<u8>> = all.into_iter().collect();
    for _ in 0..random.below(2) + 1 {
        match random.below(11) {
            0..4 => {
                for _ in 0..random.below(3) + 1 {
                    let some = match all.is_empty() {
                        true => b"none".to_vec(),
                        false => random.pick(&all).clone(),
                    };
                    let globs = [
                        Remove::Glob("*.log", |path, _| last_name(path).ends_with(b".log")),
                        Remove::Glob("b", |path, _| last_name(path) == b"b"),
                        Remove::Glob("/dir*/", |path, is_directory| {
                            is_directory && path.starts_with(b"dir") && !path.contains(&b'/')
                        }),
                        Remove::Glob("dir/**/a.txt", |path, _| {
                            path.starts_with(b"dir/") && last_name(path) == b"a.txt"
                        }),
                        Remove::Glob("*/?", |path, _| {
                            let slashes = path.iter().filter(|byte| **byte == b'/').count();
                            slashes == 1 && path[path.len() - 2] == b'/'
                        }),
                    ];
                    filter.remove.push(match random.below(10) {
                        0 => Remove::Path(b"dir".to_vec()),
                        1 => Remove::Path(b"dir/sub/".to_vec()),
                        2 => Remove::Path(b"lib/".to_vec()),
                        3..6 => random.pick(&globs).clone(),
                        _ => Remove::Path(some),
                    });
                }
            }
            4 => filter.larger_than = Some(*random.pick(&[LARGE as u64, 20])),
            5 | 6 => {
                let new = *random.pick(&[None, Some(""), Some("x\ny"), Some("caf\u{e9}")]);
                filter.replace.push((SECRET, new));
                if random.chance(30) {
                    filter.replace.push(("line 1", Some("LINE")));
                }
                if random.chance(20) {
                    filter.replace.push(("hunter", Some("H")));
                }
            }
            7 | 8 => filter.people.extend(random_people(random)),
            9 => {
                let directory = *random.pick(&["dir", "dir/sub", "lib", "Dir2"]);
                filter.directory = Some(Directory::Extract(directory.into()));
            }
            _ => {
                let directory = *random.pick(&["moved/into", "dir", "b"]);
                filter.directory = Some(Directory::MoveInto(directory.into()));
            }
        }
    }
    filter
}

fn random_people(random: &mut Random) -> Vec<Person> {
    let rules = [
        Person {
            email: Some("Ann@Old.example"),
            new_email: Some("ann@new.example"),
            ..Person::default()
        },
        Person {
            name: Some("ZO\u{c9} ANN"),
            new_name: Some("Zo\u{e9}"),
            ..Person::default()
        },
        Person {
            name: Some("ann"),
            email: Some("other@example.com"),
            new_name: Some("Other"),
            new_email: Some("o@example.com"),
        },
        Person {
            email: Some("andre@old.example"),
            new_name: Some("Andr\u{e9} X"),
            ..Person::default()
        },
        Person {
            email: Some("two@example.com"),
            new_name: Some("Two  Spaces, Jr."),
            ..Person::default()
        },
    ];
    (0..random.below(3) + 1)
        .map(|_| random.pick(&rules).clone())
        .collect()
}

fn random_edit(random: &mut Random, world: &World, repo: &TestRepo) -> Edit {
    let commit = random.pick(&world.order).clone();
    let some_paths = |random: &mut Random, commit: &str| -> Vec<Vec<u8>> {
        let listed = reference::list_changes(world, repo, commit);
        let paths = listed.into_iter().map(|change| change.path);
        paths.filter(|_| random.chance(50)).collect()
    };
    match random.below(10) {
        0..3 => Edit::Metadata {
            commit,
            message: random
                .chance(60)
                .then_some("new message \u{e9}  \n\n\n\nbody\n\n"),
            author: random
                .chance(40)
                .then_some(("New Author", "new@example.com")),
            author_date: random.chance(40).then_some("1234567890 +0530"),
            committer_date: random.chance(30).then_some("1234567890 -0330"),
        },
        3..6 => Edit::Drop(commit),
        6 | 7 => {
            let mut parts = vec![("part one", some_paths(random, &commit))];
            if random.chance(40) {
                let mut others = some_paths(random, &commit);
                others.retain(|path| !parts[0].1.contains(path));
                parts.push(("part two\n\nwith a body", others));
            }
            Edit::Split(commit, parts, random.chance(50).then_some("the rest"))
        }
        _ => {
            let ancestors: Vec<String> = world.ancestors(&commit).into_iter().collect();
            let other = random.pick(&ancestors).clone();
            let (from, to) = match random.chance(50) {
                true => (commit, other),
                false => (other, commit),
            };
            let paths = some_paths(random, &from);
            Edit::Move { from, to, paths }
        }
    }
}

fn path(path: &[u8]) -> RepoPath {
    RepoPath::new(path.to_vec()).unwrap()
}

fn to_filter(filter: &Filter) -> Rewrite {
    let text = |text: &str| text.to_owned();
    let remove = |remove: &Remove| match remove {
        Remove::Path(wanted) => PathPattern::Path { path: path(wanted) },
        Remove::Glob(glob, _) => PathPattern::Glob {
            glob: PathGlob::new(*glob).unwrap(),
        },
    };
    Rewrite::FilterHistory {
        filter: HistoryFilter {
            remove_paths: filter.remove.iter().map(remove).collect(),
            remove_larger_than: filter.larger_than,
            replace_text: filter
                .replace
                .iter()
                .map(|(find, new)| TextReplacement {
                    find: Secret::new(*find),
                    replace: new.map(Secret::new),
                })
                .collect(),
            identities: filter
                .people
                .iter()
                .map(|person| IdentityChange {
                    name: person.name.map(text),
                    email: person.email.map(text),
                    new_name: person.new_name.map(text),
                    new_email: person.new_email.map(text),
                })
                .collect(),
            directory: filter.directory.as_ref().map(|directory| match directory {
                Directory::Extract(directory) => DirectoryChange::Extract {
                    path: path(directory),
                },
                Directory::MoveInto(directory) => DirectoryChange::MoveInto {
                    path: path(directory),
                },
            }),
        },
    }
}

fn to_date(date: &str) -> CommitDate {
    let (time, zone) = date.split_once(' ').unwrap();
    let zone: i32 = zone.parse().unwrap();
    CommitDate {
        time: time.parse().unwrap(),
        utc_offset: zone / 100 * 60 + zone % 100,
    }
}

fn to_edit(edit: &Edit) -> Rewrite {
    let rev = |id: &String| Revision::new(id.clone()).unwrap();
    let files = |paths: &[Vec<u8>]| -> Vec<CommitChange> {
        let paths = paths
            .iter()
            .map(|name| CommitChange::File { path: path(name) });
        paths.collect()
    };
    match edit {
        Edit::Metadata {
            commit,
            message,
            author,
            author_date,
            committer_date,
        } => Rewrite::EditCommit {
            commit: rev(commit),
            changes: CommitMetadata {
                message: message.map(str::to_owned),
                author: author.map(|(name, email)| Identity {
                    name: name.to_owned(),
                    email: email.to_owned(),
                }),
                author_date: author_date.map(to_date),
                committer_date: committer_date.map(to_date),
            },
        },
        Edit::Drop(commit) => Rewrite::DropCommit {
            commit: rev(commit),
        },
        Edit::Split(commit, parts, rest) => Rewrite::SplitCommit {
            commit: rev(commit),
            parts: parts
                .iter()
                .map(|(message, paths)| CommitPart {
                    message: (*message).to_owned(),
                    changes: files(paths),
                })
                .collect(),
            rest_message: rest.map(str::to_owned),
        },
        Edit::Move { from, to, paths } => Rewrite::MoveChanges {
            from: rev(from),
            to: rev(to),
            changes: files(paths),
        },
    }
}

/// Changes that the user did not commit.
fn make_dirty(random: &mut Random, repo: &TestRepo, files: &Files) {
    // Absent when git was installed without its templates.
    fs::create_dir_all(repo.path().join(".git/info")).unwrap();
    fs::write(repo.path().join(".git/info/exclude"), "*.log\ndir0\n").unwrap();
    let tracked: Vec<&Vec<u8>> = files
        .iter()
        .filter(|(_, file)| file.0.starts_with("100"))
        .map(|(path, _)| path)
        .collect();
    let native = |bytes: &[u8]| path(bytes).under(repo.path()).unwrap();
    let pool = world::paths();
    for _ in 0..random.below(4) {
        let existing = (!tracked.is_empty()).then(|| native(random.pick(&tracked)));
        let existing = existing.filter(|path| path.is_file());
        match (random.below(9), existing) {
            (0 | 1, Some(path)) => fs::write(path, "local change\n").unwrap(),
            (2, Some(path)) => {
                fs::write(&path, "staged change\n").unwrap();
                repo.run(&["add".as_ref(), "--".as_ref(), path.as_os_str()]);
                if random.chance(30) {
                    fs::write(&path, "changed again\n").unwrap();
                }
            }
            (3, Some(path)) => fs::remove_file(path).unwrap(),
            (4, Some(path)) => {
                repo.run(&[
                    "rm".as_ref(),
                    "-qf".as_ref(),
                    "--cached".as_ref(),
                    "--ignore-unmatch".as_ref(),
                    "--".as_ref(),
                    path.as_os_str(),
                ]);
            }
            (5, Some(path)) => {
                // Only the date changes.
                let data = fs::read(&path).unwrap();
                fs::write(path, data).unwrap();
            }
            (kind, _) => {
                // A new file, perhaps where a rewrite puts one, and perhaps an ignored one.
                let path = native(random.pick(&pool));
                let is_free = path.symlink_metadata().is_err();
                if is_free && fs::create_dir_all(path.parent().unwrap()).is_ok() {
                    fs::write(&path, "new file\n").unwrap();
                    if kind == 6 {
                        let options = if random.chance(30) { "-fN" } else { "-f" };
                        // Fails inside a submodule.
                        repo.try_run(&[
                            "add".as_ref(),
                            options.as_ref(),
                            "--".as_ref(),
                            path.as_os_str(),
                        ]);
                    }
                }
            }
        }
    }
}

fn on_disk(world: &World, file: &File) -> Option<OnDisk> {
    let data = || world.store.data(&file.1).to_vec();
    match file.0 {
        "160000" => None,
        "120000" if cfg!(unix) => Some(OnDisk::Link(data())),
        mode => Some(OnDisk::File {
            data: data(),
            is_executable: cfg!(unix) && mode == "100755",
        }),
    }
}

fn by_quoted_path(files: &Files) -> BTreeMap<String, File> {
    files
        .iter()
        .map(|(path, file)| (reference::quote(path), file.clone()))
        .collect()
}

/// Checks that the files and the index follow the commit, without losing a local change.
fn check_checkout(world: &World, before: &Visible, after: &Visible, old: &Files, new: &Files) {
    let (old, new) = (by_quoted_path(old), by_quoted_path(new));
    let mut paths: BTreeSet<&String> = old.keys().chain(new.keys()).collect();
    for visible in [before, after] {
        paths.extend(visible.index.keys().chain(visible.files.keys()));
    }
    for path in paths {
        let entry = |file: Option<&File>| file.map(|(mode, id)| format!("H {mode} {id} 0"));
        let (old, new) = (old.get(path), new.get(path));
        let is_staged = before.index.get(path) != entry(old).as_ref();
        let expected = if is_staged {
            before.index.get(path).cloned()
        } else {
            entry(new)
        };
        assert_eq!(after.index.get(path), expected.as_ref(), "index at {path}");

        let is_submodule = |file: Option<&File>| file.is_some_and(|file| file.0 == "160000");
        if is_submodule(old) || is_submodule(new) {
            continue;
        }
        let file = before.files.get(path);
        // Git writes again a file that changes when it is only missing from the worktree.
        let is_missing = !is_staged && file.is_none() && old != new;
        let was_clean =
            is_missing || !is_staged && file.cloned() == old.and_then(|file| on_disk(world, file));
        let expected = match was_clean {
            true => new.and_then(|file| on_disk(world, file)),
            false => file.cloned(),
        };
        assert_eq!(after.files.get(path), expected.as_ref(), "file at {path}");
    }
}

/// Whether a local change is really in the way of the new files.
fn is_in_the_way(world: &World, before: &Visible, old: &Files, new: &Files) -> bool {
    let (old, new) = (by_quoted_path(old), by_quoted_path(new));
    let paths: BTreeSet<&String> = before
        .index
        .keys()
        .chain(before.files.keys())
        .chain(old.keys())
        .collect();
    paths.into_iter().any(|path| {
        let entry = old.get(path).map(|(mode, id)| format!("H {mode} {id} 0"));
        let file = old.get(path).and_then(|file| on_disk(world, file));
        let is_dirty =
            before.index.get(path) != entry.as_ref() || before.files.get(path) != file.as_ref();
        let touches = |other: &String| {
            let (path, other) = (path.trim_matches('"'), other.trim_matches('"'));
            other.starts_with(&format!("{path}/")) || path.starts_with(&format!("{other}/"))
        };
        let changed = |name: &String| old.get(name) != new.get(name);
        is_dirty && (changed(path) || new.keys().any(|name| touches(name) && changed(name)))
    })
}

pub struct Case {
    pub world: World,
    pub repo: TestRepo,
    pub before: Visible,
    pub head_files: Files,
}

fn scope_of(random: &mut Random, world: &World, is_filter: bool) -> Option<RewriteScope> {
    match random.below(10) {
        0 => Some(RewriteScope::Branches),
        1 => Some(RewriteScope::BranchesAndTags),
        2 => {
            let names: Vec<&String> = world
                .refs
                .keys()
                .filter(|name| !name.starts_with("refs/remotes/"))
                .collect();
            let mut names: BTreeSet<&String> = (0..random.below(3) + 1)
                .map(|_| *random.pick(&names))
                .collect();
            if !is_filter {
                names.retain(|name| !name.contains("/v"));
                if names.is_empty() {
                    return None;
                }
            }
            let names = names
                .into_iter()
                .map(|name| FullRefName::new(name.clone()).unwrap());
            Some(RewriteScope::Refs {
                names: names.collect(),
            })
        }
        _ => None,
    }
}

/// The refs that a scope designates, HEAD included if it is on no branch.
fn moving(world: &World, scope: &RewriteScope) -> BTreeMap<String, String> {
    let mut moving: BTreeMap<String, String> = world
        .refs
        .iter()
        .filter(|(name, _)| match scope {
            RewriteScope::Branches => name.starts_with("refs/heads/"),
            RewriteScope::BranchesAndTags => {
                name.starts_with("refs/heads/") || name.starts_with("refs/tags/")
            }
            RewriteScope::Refs { names } => names.iter().any(|other| other.as_str() == *name),
        })
        .map(|(name, id)| (name.clone(), id.clone()))
        .collect();
    if let Head::Detached(id) = &world.head
        && !matches!(scope, RewriteScope::Refs { .. })
    {
        moving.insert("HEAD".into(), id.clone());
    }
    moving
}

fn commit_of(world: &World, id: &str) -> Option<String> {
    let mut id = id;
    while let Some(tag) = world.tags.get(id) {
        id = &tag.object;
    }
    world.commits.contains_key(id).then(|| id.to_owned())
}

/// To look into a failure.
#[allow(clippy::disallowed_methods)] // Independent from the runner on purpose.
fn keep_copy(repo: &TestRepo, name: &str) {
    if let Some(directory) = std::env::var_os("JSI_GIT_FUZZ_COPY") {
        let target = std::path::Path::new(&directory).join(name);
        fs::create_dir_all(&directory).unwrap();
        let mut command = std::process::Command::new("cp");
        command
            .arg("-a")
            .arg(repo.path())
            .arg(target)
            .status()
            .unwrap();
    }
}

async fn run(seed: u64, tally: &mut Tally) {
    let mut random = Random::new(seed);
    let random = &mut random;
    let profile = Profile {
        commits: number("JSI_GIT_FUZZ_COMMITS", 14) as usize,
        linear: random.chance(25),
        exotic: random.chance(70),
    };
    let mut world = World::generate(random, profile);
    let sandbox = Sandbox::new();
    let repo = world.create(random, &sandbox, "repo");
    // Drawn apart, so that a seed always gives the same history.
    let linked = around::add(&mut Random::new(!seed), &world, &sandbox, &repo);
    let head = match &world.head {
        Head::Branch(name) => world.refs[*name].clone(),
        Head::Detached(id) => id.clone(),
    };
    let head_files = world.commits[&head].files.clone();
    let is_filter = random.chance(50);
    let scope = scope_of(random, &world, is_filter);
    let options = RewriteOptions {
        scope: scope.clone(),
        emptied: *random.pick(&[None, Some(EmptiedCommits::Keep), Some(EmptiedCommits::Drop)]),
        keep_committer: random.chance(40),
    };
    let scope = scope.unwrap_or(match is_filter {
        true => RewriteScope::BranchesAndTags,
        false => RewriteScope::Branches,
    });
    let drops = match options.emptied {
        None => is_filter,
        Some(emptied) => emptied == EmptiedCommits::Drop,
    };
    let mut moving = moving(&world, &scope);
    if let Some(linked) = &linked
        && !linked.name.starts_with("refs/")
        && !matches!(scope, RewriteScope::Refs { .. })
    {
        moving.insert(linked.name.clone(), linked.before.head.clone());
    }
    let moving = moving;

    let mut filter = Filter::default();
    let mut edit = None;
    let rewrite = if is_filter {
        filter = random_filter(random, &world);
        to_filter(&filter)
    } else {
        let some = random_edit(random, &world, &repo);
        let rewrite = to_edit(&some);
        edit = Some(some);
        rewrite
    };
    if let Edit::Move { from, to, paths } = edit.as_ref().unwrap_or(&Edit::Drop(String::new()))
        && (from == to || paths.is_empty())
    {
        return tally.add("skipped: nothing to move");
    }
    let context = format!("seed {seed}: {options:?} {filter:?} {edit:?}");
    #[cfg(unix)]
    if !profile.exotic && linked.is_none() {
        let request = (&filter, edit.as_ref());
        external::compare(&world, &repo, request, &rewrite, &context, tally).await;
    }
    if random.chance(60) {
        make_dirty(random, &repo, &head_files);
    }
    let before = Visible::read(&repo);
    let problems = state::problems(&repo);
    keep_copy(&repo, "before");
    let mut git = repo.git().await;
    if std::env::var_os("JSI_GIT_FUZZ_TRACE").is_some() {
        git = git.with_observer(std::sync::Arc::new(
            |record: &git_core::runner::CommandRecord| {
                if let Some(result) = &record.result {
                    eprintln!(
                        "{} -> {:?} {}",
                        record.command, result.exit_code, result.stderr
                    );
                }
            },
        ));
    }

    // What must happen.
    let planned = plan(&git, &rewrite, &options).await;
    assert_eq!(
        Visible::read(&repo),
        before,
        "planning changed something: {context}"
    );
    let planned = match planned {
        Ok(planned) => planned,
        Err(error) => {
            let is_known = check_error(&world, edit.as_ref(), &error.message);
            assert!(is_known, "{error:?}\n{context}");
            return tally.add(format!(
                "error: {}",
                error.message.split('\'').next().unwrap()
            ));
        }
    };
    let committer = match &planned {
        PlanResult::Ready { plan } => plan.committer.clone(),
        PlanResult::Refused { .. } => (!options.keep_committer && !is_filter)
            .then(|| repo.run(&["var", "GIT_COMMITTER_IDENT"]).trim().to_owned()),
    };
    let mut in_scope = BTreeSet::new();
    for id in moving.values() {
        if let Some(commit) = commit_of(&world, id) {
            in_scope.extend(world.ancestors(&commit));
        }
    }
    let expected = match &edit {
        None => Ok(reference::filter(&mut world, &filter, drops)),
        Some(edit) => {
            if let Some(reason) = unsuitable(&world, edit, &in_scope) {
                let PlanResult::Refused { reason: actual } = &planned else {
                    panic!("not refused, {reason}: {context}");
                };
                assert!(
                    format!("{actual:?}").starts_with(reason),
                    "{actual:?}\n{context}"
                );
                return tally.add(format!("refused: {reason}"));
            }
            reference::edit(
                &mut world,
                &repo,
                edit,
                &in_scope,
                committer.as_deref(),
                drops,
            )
        }
    };
    let mut expected = match (expected, &planned) {
        (Err(Refusal::Conflict(id)), PlanResult::Refused { reason }) => {
            let RewriteRefusal::Conflict { commit, .. } = reason else {
                panic!("refused for {reason:?} instead of a conflict: {context}");
            };
            if *commit != id {
                // Several lines can conflict, and versions of git do not list them in the same order.
                // The reference must stop there too when it starts with that line.
                let actual = commit.to_string();
                let (line, others): (Vec<_>, Vec<_>) = std::mem::take(&mut world.order)
                    .into_iter()
                    .partition(|id| world.is_ancestor(id, &actual));
                world.order = [line, others].concat();
                let edit = edit.as_ref().expect("filters have no conflict");
                let again = reference::edit(
                    &mut world,
                    &repo,
                    edit,
                    &in_scope,
                    committer.as_deref(),
                    drops,
                );
                assert!(
                    matches!(&again, Err(Refusal::Conflict(id)) if *id == actual),
                    "stopped at {actual} instead of {id}: {context}"
                );
            }
            return tally.add("refused: Conflict");
        }
        (Err(Refusal::Conflict(id)), PlanResult::Ready { .. }) => {
            panic!("a conflict was expected at {id}: {context}")
        }
        (Err(Refusal::Unknown), PlanResult::Refused { .. }) => {
            return tally.add("refused, not verified (renames)");
        }
        (
            Ok(_),
            PlanResult::Refused {
                reason: RewriteRefusal::NothingChanges,
            },
        ) if edit.as_ref().is_some_and(asks_nothing) => {
            return tally.add("refused: NothingChanges");
        }
        (Err(Refusal::Unknown), PlanResult::Ready { .. }) => None,
        (Ok(expected), _) => Some(expected),
    };

    let mut targets: BTreeMap<String, Option<String>> = BTreeMap::new();
    if let Some(expected) = &mut expected {
        // Only what refs that move contain is announced.
        expected.commits.retain(|id, _| in_scope.contains(id));
        expected.emptied.retain(|id| in_scope.contains(id));
        for (name, id) in &moving {
            let new = reference::target(&mut world, expected, &filter, id);
            if new.as_ref() != Some(id) {
                targets.insert(name.clone(), new);
            }
        }
    }
    let plan = match planned {
        PlanResult::Ready { plan } => plan,
        PlanResult::Refused { reason } => {
            let current = match &world.head {
                Head::Branch(name) => *name,
                Head::Detached(_) => "HEAD",
            };
            let is_right = match &reason {
                RewriteRefusal::NothingChanges | RewriteRefusal::NotInScope { .. } => {
                    targets.is_empty()
                }
                RewriteRefusal::NothingLeft { name } => {
                    targets.get(name) == Some(&None)
                        && (!is_filter
                            || name == current
                            || linked.as_ref().is_some_and(|linked| linked.name == *name))
                }
                RewriteRefusal::DirtyWorktree { .. } => {
                    let new = targets.get(current).cloned().flatten().unwrap();
                    is_in_the_way(&world, &before, &head_files, &world.commits[&new].files)
                }
                _ => false,
            };
            assert!(is_right, "wrongly refused: {reason:?}\n{context}");
            let reason = format!("{reason:?}");
            return tally.add(format!("refused: {}", reason.split(' ').next().unwrap()));
        }
    };

    // What happens.
    if let Some(expected) = &expected {
        let refs: BTreeMap<String, Option<String>> = plan
            .refs
            .iter()
            .map(|reference| (reference.name.clone(), reference.new.clone()))
            .collect();
        if refs != targets {
            explain(&world, expected, &repo, &git, &rewrite, &options, &plan).await;
        }
        assert_eq!(refs, targets, "{context}");
        let emptied: BTreeSet<String> = plan.emptied.iter().cloned().collect();
        assert_eq!(emptied, expected.emptied, "{context}");
    }
    let names: Vec<String> = plan
        .refs
        .iter()
        .map(|reference| reference.name.clone())
        .filter(|name| name.starts_with("refs/"))
        .collect();
    let request = SnapshotRequest::worktree("rewrite").with_refs(names);
    // As the application does.
    let there = match &linked {
        Some(linked) => Some(linked.repo.git().await),
        None => None,
    };
    let run = async || match &there {
        None => Ok((execute(&git, &rewrite, &options, &plan).await?, None)),
        Some(there) => {
            let request = SnapshotRequest::worktree("rewrite");
            let run = async || execute(&git, &rewrite, &options, &plan).await;
            undo::protect(there, request, run).await
        }
    };
    let ((result, id_there), id) = undo::protect(&git, request, run)
        .await
        .unwrap_or_else(|error| panic!("{error:?}\n{context}"));
    let RewriteResult::Done { outcome } = result else {
        panic!("not done: {result:?}\n{context}");
    };
    assert_eq!(outcome.refs, plan.refs, "{context}");
    let old: Vec<String> = outcome
        .commits
        .iter()
        .map(|mapping| mapping.old.clone())
        .collect();
    if let Some(expected) = &expected {
        let commits: BTreeMap<String, Vec<String>> = outcome
            .commits
            .into_iter()
            .map(|mapping| (mapping.old, mapping.new))
            .collect();
        assert_eq!(commits, expected.commits, "{context}");
    }

    // What must be true of any result.
    keep_copy(&repo, "after");
    let after = Visible::read(&repo);
    let mut refs = before.refs.clone();
    for reference in &plan.refs {
        match &reference.new {
            Some(new) if reference.name.starts_with("refs/") => {
                refs.insert(reference.name.clone(), new.clone());
            }
            Some(_) => {}
            None => {
                refs.remove(&reference.name);
            }
        }
    }
    assert_eq!(after.refs, refs, "{context}");
    let new_problems: Vec<String> = state::problems(&repo)
        .into_iter()
        .filter(|problem| !problems.contains(problem))
        .collect();
    assert!(new_problems.is_empty(), "{new_problems:?}\n{context}");
    if expected.is_some() {
        let head = repo.rev("HEAD");
        let new = world.commits[&head].files.clone();
        let check = std::panic::AssertUnwindSafe(|| {
            check_checkout(&world, &before, &after, &head_files, &new);
        });
        if std::panic::catch_unwind(check).is_err() {
            panic!("{context}");
        }
        if is_filter {
            check_nothing_remains(&world, &filter, &repo, &moving, &context);
        }
        if let Some(linked) = &linked {
            let files = &world.commits[&linked.repo.rev("HEAD")].files;
            linked.check(Some(files), &context);
            tally.add("with another worktree");
        }
        tally.add(format!("compared: {}", kind(&rewrite)));
    } else {
        tally.add(format!("not compared (renames): {}", kind(&rewrite)));
    }

    if random.chance(20) {
        check_purge(
            &repo,
            linked.as_ref().map(|linked| &linked.repo),
            &old,
            &after,
            &context,
        )
        .await;
        return tally.add("purged");
    }

    // A known limit of Undo, which never writes where there was a submodule, nor the reverse.
    if swaps_submodule(&before, &after)
        || linked
            .as_ref()
            .is_some_and(|linked| swaps_submodule(&linked.before, &Visible::read(&linked.repo)))
    {
        return tally.add("undo not verified: a submodule in place of a file");
    }

    // Undo and redo. The other worktree first: see `branches_of_other_worktrees_go_back`.
    if let (Some(there), Some(id)) = (&there, &id_there) {
        let outcome = undo::undo(there, id, false).await;
        assert!(
            matches!(outcome, Ok(UndoOutcome::Done { .. })),
            "{outcome:?}\n{context}"
        );
    }
    let Some(id) = id else {
        // Only the detached HEAD of the other worktree changed.
        assert_eq!(before, after, "nothing to undo: {context}");
        assert!(id_there.is_some(), "nothing to undo: {context}");
        return;
    };
    let outcome = undo::undo(&git, &id, false).await;
    let Ok(UndoOutcome::Done { redo }) = outcome else {
        panic!("{outcome:?}\n{context}");
    };
    assert_eq!(Visible::read(&repo), before, "undo: {context}");
    if let Some(linked) = &linked {
        assert_eq!(
            Visible::read(&linked.repo),
            linked.before,
            "undo there: {context}"
        );
        return;
    }
    let redo = redo.unwrap();
    let outcome = undo::undo(&git, &redo, false).await;
    assert!(
        matches!(outcome, Ok(UndoOutcome::Done { .. })),
        "{outcome:?}\n{context}"
    );
    assert_eq!(Visible::read(&repo), after, "redo: {context}");
}

/// Only what is still used remains, and nothing visible changes.
async fn check_purge(
    repo: &TestRepo,
    linked: Option<&TestRepo>,
    old: &[String],
    after: &Visible,
    context: &str,
) {
    let stashes = repo.run(&["stash", "list", "--format=%H"]);
    let there = linked.map(Visible::read);
    let revisions: Vec<Revision> = old
        .iter()
        .map(|id| Revision::new(id.clone()).unwrap())
        .collect();
    let outcome = purge(&repo.git().await, &revisions).await;
    let outcome = outcome.unwrap_or_else(|error| panic!("{error:?}\n{context}"));
    assert_eq!(Visible::read(repo), *after, "purge: {context}");
    assert_eq!(linked.map(Visible::read), there, "purge: {context}");
    assert_eq!(
        repo.run(&["stash", "list", "--format=%H"]),
        stashes,
        "purge: {context}"
    );
    let objects = state::objects(repo);
    let remaining: BTreeSet<&String> = old.iter().filter(|id| objects.contains_key(*id)).collect();
    assert_eq!(
        outcome.remaining.iter().collect::<BTreeSet<_>>(),
        remaining,
        "{context}"
    );
    if repo.path().join(".git/objects/info/alternates").exists() {
        // What is borrowed is not ours to destroy.
        return;
    }
    let mut tips: Vec<String> = state::read_refs(repo).into_values().collect();
    for repo in [Some(repo), linked].into_iter().flatten() {
        tips.push(repo.rev("HEAD"));
        let index = repo.run(&["ls-files", "--stage"]);
        tips.extend(
            index
                .lines()
                .map(|line| line.split(' ').nth(1).unwrap().to_owned()),
        );
    }
    // Every entry of a reflog is used, also those of the stashes.
    let grafts = repo.path().join(".git/info/grafts").exists();
    let reflogs = repo.run(&["reflog", "--all", "--format=%H"]);
    tips.extend(reflogs.lines().map(str::to_owned));
    let reachable = state::reachable(&objects, tips.clone());
    let unused: Vec<&String> = objects
        .keys()
        .filter(|id| !reachable.contains(*id))
        .collect();
    // The index names the trees of the directories that it contains, and git keeps them.
    let indexes: Vec<Vec<u8>> = [Some(repo), linked]
        .into_iter()
        .flatten()
        .filter_map(|repo| {
            let args = ["rev-parse", "--path-format=absolute", "--git-path", "index"];
            fs::read(repo.run(&args).trim_end()).ok()
        })
        .collect();
    let is_in_index = |id: &str| {
        let raw: Vec<u8> = (0..id.len())
            .step_by(2)
            .map(|at| u8::from_str_radix(&id[at..at + 2], 16).unwrap())
            .collect();
        repo.run(&["cat-file", "-t", id]) == "tree\n"
            && indexes
                .iter()
                .any(|index| index.windows(raw.len()).any(|part| part == raw))
    };
    // A graft adds a parent, which git keeps.
    assert!(
        unused
            .iter()
            .all(|id| grafts || is_empty_tree(id) || is_in_index(id)),
        "{unused:?} {context}"
    );
    // What remains is explained.
    assert!(
        remaining.is_empty() || grafts || !outcome.kept_by.is_empty(),
        "{context}"
    );
}

/// Git does not need it to be stored.
fn is_empty_tree(id: &str) -> bool {
    id.starts_with("4b825dc642cb") || id.starts_with("6ef19b41225c")
}

fn kind(rewrite: &Rewrite) -> &'static str {
    match rewrite {
        Rewrite::EditCommit { .. } => "edit",
        Rewrite::DropCommit { .. } => "drop",
        Rewrite::SplitCommit { .. } => "split",
        Rewrite::MoveChanges { .. } => "move",
        Rewrite::FilterHistory { .. } => "filter",
    }
}

/// Whether something is a submodule before, and a file or its directory after, or the reverse.
fn swaps_submodule(before: &Visible, after: &Visible) -> bool {
    let is_module = |entry: &String| entry.contains(" 160000 ");
    [(before, after), (after, before)]
        .iter()
        .any(|(one, other)| {
            one.index
                .iter()
                .filter(|(_, entry)| is_module(entry))
                .any(|(path, _)| {
                    let path = path.trim_matches('"');
                    other
                        .index
                        .iter()
                        .filter(|(_, entry)| !is_module(entry))
                        .any(|(name, _)| {
                            let name = name.trim_matches('"');
                            name == path
                                || name.starts_with(&format!("{path}/"))
                                || path.starts_with(&format!("{name}/"))
                        })
                })
        })
}

fn asks_nothing(edit: &Edit) -> bool {
    matches!(
        edit,
        Edit::Metadata {
            message: None,
            author: None,
            author_date: None,
            committer_date: None,
            ..
        }
    )
}

/// Errors that are right, because the request is not.
fn check_error(world: &World, edit: Option<&Edit>, message: &str) -> bool {
    let commit = match edit {
        Some(Edit::Metadata { commit, .. } | Edit::Split(commit, ..)) => &world.commits[commit],
        _ => return false,
    };
    let is_empty_part = |parts: &Vec<(_, Vec<Vec<u8>>)>| parts.iter().any(|part| part.1.is_empty());
    match edit {
        Some(Edit::Split(_, parts, _)) if message.contains("nothing of its own") => {
            is_empty_part(parts)
        }
        Some(Edit::Split(..)) if message.contains("at least two parts") => true,
        _ if message.contains("from its encoding") => {
            commit
                .encoding()
                .is_some_and(|encoding| encoding != b"UTF-8")
                && (commit.encoding() != Some(b"ISO-8859-1") || commit.body.contains(&0))
        }
        _ => message.contains("author is damaged") && !commit.author.contains(&b'>'),
    }
}

/// Why an edit is refused whatever the files contain.
fn unsuitable(world: &World, edit: &Edit, scope: &BTreeSet<String>) -> Option<&'static str> {
    let targets = match edit {
        Edit::Metadata { commit, .. } => {
            return (!scope.contains(commit)).then_some("NotInScope");
        }
        Edit::Drop(commit) | Edit::Split(commit, ..) => vec![commit],
        Edit::Move { from, to, .. } => vec![from, to],
    };
    for id in &targets {
        // The first commit is always found, even if nothing contains it.
        if !scope.contains(*id) && targets.len() > 1 {
            return Some("");
        }
        if world.commits[*id].parents.len() > 1 {
            return Some("MergeCommit");
        }
    }
    (!scope.contains(targets[0])).then_some("NotInScope")
}

/// Nothing that was to be removed can be reached from the refs that moved.
fn check_nothing_remains(
    world: &World,
    filter: &Filter,
    repo: &TestRepo,
    moving: &BTreeMap<String, String>,
    context: &str,
) {
    let names: Vec<&String> = moving
        .iter()
        .filter(|(_, id)| commit_of(world, id).is_some())
        .map(|(name, _)| name)
        .collect();
    let refs = state::read_refs(repo);
    let mut tips: Vec<String> = names
        .into_iter()
        .filter_map(|name| refs.get(name))
        .cloned()
        .collect();
    if moving.contains_key("HEAD") {
        tips.push(repo.rev("HEAD"));
    }
    let objects = state::objects(repo);
    let reachable = state::reachable(&objects, tips);
    for id in reachable {
        let (kind, data) = &objects[&id];
        let is_binary = data[..data.len().min(8000)].contains(&0);
        if kind == "blob"
            && filter
                .larger_than
                .is_some_and(|limit| data.len() as u64 > limit)
        {
            // Replacing text can make it larger.
            assert!(!filter.replace.is_empty(), "large blob {id}: {context}");
        }
        for (find, _) in &filter.replace {
            if (kind == "blob" && !is_binary) || kind == "commit" || kind == "tag" {
                let body = match kind.as_str() {
                    "blob" => 0,
                    _ => data.windows(2).position(|pair| pair == b"\n\n").unwrap(),
                };
                let found = data[body..]
                    .windows(find.len())
                    .any(|part| part == find.as_bytes());
                // An empty replacement can bring two halves together.
                let can_join = filter.replace.iter().any(|(_, new)| *new == Some(""));
                assert!(
                    !found || can_join,
                    "'{find}' remains in {kind} {id}: {context}"
                );
            }
        }
    }
}

/// Shows the first commit that differs.
async fn explain(
    world: &World,
    expected: &Expected,
    repo: &TestRepo,
    git: &git_core::runner::Git,
    rewrite: &Rewrite,
    options: &RewriteOptions,
    plan: &git_core::rewrite::RewritePlan,
) {
    let result = execute(git, rewrite, options, plan).await;
    let Ok(RewriteResult::Done { outcome }) = result else {
        eprintln!("{result:?}");
        return;
    };
    let objects = state::objects(repo);
    let actual: BTreeMap<String, Vec<String>> = outcome
        .commits
        .into_iter()
        .map(|mapping| (mapping.old, mapping.new))
        .collect();
    for id in &world.order {
        if actual.get(id) == expected.commits.get(id) {
            continue;
        }
        eprintln!("commit {id} differs");
        let show = |name: &str, ids: &[String]| {
            for id in ids {
                let data = match objects.get(id) {
                    Some((_, data)) => &data[..],
                    None => world.store.data(id),
                };
                eprintln!(
                    "{name} {id}:\n{}",
                    data[..data.len().min(1500)].escape_ascii()
                );
                let tree = std::str::from_utf8(&data[5..]).map_or("", |_| "");
                eprint!("{tree}");
            }
        };
        show("original", std::slice::from_ref(id));
        show("actual", actual.get(id).unwrap_or(&vec![id.clone()]));
        show(
            "expected",
            expected.commits.get(id).unwrap_or(&vec![id.clone()]),
        );
        return;
    }
}

fn number(name: &str, default: u64) -> u64 {
    std::env::var(name).map_or(default, |value| value.parse().unwrap())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
#[cfg_attr(windows, ignore = "the reference was never tried there")]
async fn random_rewrites_match_the_reference() {
    let first = number("JSI_GIT_FUZZ_SEED", 1);
    let count = number("JSI_GIT_FUZZ_COUNT", 24);
    let jobs = number("JSI_GIT_FUZZ_JOBS", 3);
    let mut tally = Tally::default();
    let mut failures = Vec::new();
    let mut running = tokio::task::JoinSet::new();
    let mut seeds = first..first + count;
    loop {
        while running.len() < jobs as usize
            && let Some(seed) = seeds.next()
        {
            // A task of its own, so that a failure does not stop the others.
            running.spawn(async move {
                let one = tokio::spawn(async move {
                    let mut tally = Tally::default();
                    run(seed, &mut tally).await;
                    tally
                });
                (seed, one.await)
            });
        }
        let Some(result) = running.join_next().await else {
            break;
        };
        match result.unwrap() {
            (_, Ok(one)) => {
                for (what, count) in one.0 {
                    *tally.0.entry(what).or_default() += count;
                }
            }
            (seed, Err(_)) => failures.push(seed),
        }
    }
    failures.sort_unstable();
    for (what, count) in &tally.0 {
        println!("{count:6} {what}");
    }
    assert!(failures.is_empty(), "failed: {failures:?}");
}
