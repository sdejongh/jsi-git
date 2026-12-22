//! What a rewrite must give, computed in the simplest way: whole lists of files, one commit at a
//! time. Written from the documentation of the module, without its code.

use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs,
};

use git_core::testkit::TestRepo;

use crate::world::{Commit, File, Files, Store, World};

/// A file or a directory to remove.
#[derive(Clone, Debug)]
pub enum Remove {
    Path(Vec<u8>),
    /// A glob, and what it must match: a path, and whether it is a directory.
    Glob(&'static str, fn(&[u8], bool) -> bool),
}

#[derive(Clone, Debug, Default)]
pub struct Person {
    pub name: Option<&'static str>,
    pub email: Option<&'static str>,
    pub new_name: Option<&'static str>,
    pub new_email: Option<&'static str>,
}

#[derive(Clone, Debug)]
pub enum Directory {
    Extract(Vec<u8>),
    MoveInto(Vec<u8>),
}

#[derive(Clone, Debug, Default)]
pub struct Filter {
    pub remove: Vec<Remove>,
    pub larger_than: Option<u64>,
    pub replace: Vec<(&'static str, Option<&'static str>)>,
    pub people: Vec<Person>,
    pub directory: Option<Directory>,
}

#[derive(Clone, Debug)]
pub enum Edit {
    Metadata {
        commit: String,
        message: Option<&'static str>,
        author: Option<(&'static str, &'static str)>,
        author_date: Option<&'static str>,
        committer_date: Option<&'static str>,
    },
    Drop(String),
    /// Paths chosen for each part, and the message of the rest.
    Split(
        String,
        Vec<(&'static str, Vec<Vec<u8>>)>,
        Option<&'static str>,
    ),
    Move {
        from: String,
        to: String,
        paths: Vec<Vec<u8>>,
    },
}

#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    Conflict(String),
    /// Only a real merge can tell.
    Unknown,
}

#[derive(Default)]
pub struct Expected {
    /// What replaces the commits that change.
    pub commits: BTreeMap<String, Vec<String>>,
    /// Where refs to these commits go.
    pub moved: HashMap<String, Option<String>>,
    pub emptied: BTreeSet<String>,
}

/// `Name <email> date`
fn split_person(value: &[u8]) -> Option<(&[u8], &[u8], &[u8])> {
    let end = value.iter().rposition(|byte| *byte == b'>')?;
    let start = value.iter().position(|byte| *byte == b'<')?;
    (start < end).then(|| (&value[..start], &value[start + 1..end], &value[end + 1..]))
}

fn latin1(data: &[u8]) -> Vec<u8> {
    let text: String = data.iter().map(|byte| *byte as char).collect();
    text.into_bytes()
}

/// The same commit in UTF-8, if it is in a known other encoding.
fn converted(commit: &Commit) -> Option<Commit> {
    if commit.encoding() != Some(b"ISO-8859-1") || commit.body.contains(&0) {
        return None;
    }
    let mut new = commit.clone();
    new.headers.retain(|(name, _)| *name != "encoding");
    new.author = latin1(&commit.author);
    new.committer = latin1(&commit.committer);
    new.body = latin1(&commit.body);
    Some(new)
}

impl Filter {
    fn person(&self, value: &[u8]) -> Vec<u8> {
        let Some((name, email, date)) = split_person(value) else {
            return value.to_vec();
        };
        let lower = |text: &[u8]| String::from_utf8_lossy(text).trim().to_lowercase();
        let matches = |wanted: &Option<&str>, actual: &[u8]| {
            wanted.is_none_or(|wanted| wanted.to_lowercase() == lower(actual))
        };
        let is_precise = |rule: &&Person| rule.name.is_some() && rule.email.is_some();
        let precise = self.people.iter().filter(is_precise);
        let vague = self.people.iter().filter(|rule| !is_precise(rule));
        let mut rules = precise.chain(vague);
        let found = rules.find(|rule| matches(&rule.name, name) && matches(&rule.email, email));
        let Some(rule) = found else {
            return value.to_vec();
        };
        // Unusual spaces stay as they are.
        let new_name = match rule.new_name {
            Some(new) if new.as_bytes() != name.trim_ascii_end() => format!("{new} ").into_bytes(),
            _ => name.to_vec(),
        };
        let new_email = rule.new_email.map_or(email, str::as_bytes);
        [&new_name[..], b"<", new_email, b">", date].concat()
    }

    pub fn text(&self, text: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut rest = text;
        while let Some(first) = rest.first() {
            let found = self
                .replace
                .iter()
                .filter(|(find, _)| rest.starts_with(find.as_bytes()));
            // The first of the longest.
            match found.rev().max_by_key(|(find, _)| find.len()) {
                Some((find, new)) => {
                    out.extend_from_slice(new.unwrap_or("***REMOVED***").as_bytes());
                    rest = &rest[find.len()..];
                }
                None => {
                    out.push(*first);
                    rest = &rest[1..];
                }
            }
        }
        out
    }

    fn removes(&self, path: &[u8]) -> bool {
        // A path is removed with any directory that contains it.
        let parents = (0..path.len()).filter(|end| path[*end] == b'/');
        let all = parents
            .map(|end| (&path[..end], true))
            .chain([(path, false)]);
        all.into_iter().any(|(path, is_directory)| {
            self.remove.iter().any(|remove| match remove {
                Remove::Path(wanted) => match wanted.strip_suffix(b"/") {
                    Some(wanted) => is_directory && wanted == path,
                    None => wanted == path,
                },
                Remove::Glob(_, matches) => matches(path, is_directory),
            })
        })
    }

    pub fn files(&self, store: &mut Store, files: &Files) -> Files {
        let mut new = Files::new();
        for (path, (mode, id)) in files {
            let mut id = id.clone();
            if self.removes(path) {
                continue;
            }
            if *mode != "160000" {
                let data = store.data(&id).to_vec();
                if self
                    .larger_than
                    .is_some_and(|limit| data.len() as u64 > limit)
                {
                    continue;
                }
                if !data[..data.len().min(8000)].contains(&0) {
                    let replaced = self.text(&data);
                    if *mode == "120000" && replaced.is_empty() && !data.is_empty() {
                        // Not a link any more.
                        continue;
                    }
                    id = store.add("blob", replaced);
                }
            }
            let path = match &self.directory {
                None => path.clone(),
                Some(Directory::MoveInto(directory)) => [&directory[..], b"/", path].concat(),
                Some(Directory::Extract(directory)) => {
                    let prefix = [&directory[..], b"/"].concat();
                    match path.strip_prefix(&prefix[..]) {
                        Some(path) => path.to_vec(),
                        None => continue,
                    }
                }
            };
            new.insert(path, (mode, id));
        }
        new
    }

    /// The names and the message.
    fn describe(&self, commit: &Commit) -> Commit {
        let apply = |commit: &Commit| Commit {
            author: self.person(&commit.author),
            committer: self.person(&commit.committer),
            body: self.text(&commit.body),
            ..commit.clone()
        };
        let mut new = match converted(commit) {
            Some(converted) => match apply(&converted) {
                new if new == converted => commit.clone(),
                new => new,
            },
            None => apply(commit),
        };
        // They cannot change without losing their signature.
        new.headers
            .retain(|(name, value)| *name != "mergetag" || self.text(value) == *value);
        new
    }
}

fn without_signature(commit: &mut Commit) {
    commit
        .headers
        .retain(|(name, _)| !name.starts_with("gpgsig"));
}

fn without_merged_tags(commit: &mut Commit) {
    commit.headers.retain(|(name, _)| *name != "mergetag");
}

pub fn filter(world: &mut World, filter: &Filter, drop_emptied: bool) -> Expected {
    let mut expected = Expected::default();
    // Includes the new commits, to look for ancestors among them.
    let mut dropped: BTreeSet<String> = BTreeSet::new();
    for id in world.order.clone() {
        let old = world.commits[&id].clone();
        let mut new = filter.describe(&old);
        new.files = filter.files(&mut world.store, &old.files);

        let target = |expected: &Expected, parent: &String| match expected.moved.get(parent) {
            Some(target) => target.clone(),
            None => Some(parent.clone()),
        };
        // New parents, with the old one each comes from.
        let mut parents: Vec<(String, String)> = Vec::new();
        for parent in &old.parents {
            if let Some(new) = target(&expected, parent)
                && !parents.iter().any(|(known, _)| *known == new)
            {
                parents.push((new, parent.clone()));
            }
        }
        // A parent that was dropped can now be an ancestor of another one, which it was not.
        let all = parents.clone();
        parents.retain(|(new, old)| {
            let is_useless = |(other, old_other): &(String, String)| {
                other != new && world.is_ancestor(new, other) && !world.is_ancestor(old, old_other)
            };
            !(dropped.contains(old) && all.iter().any(is_useless))
        });
        new.parents = parents.into_iter().map(|(new, _)| new).collect();
        if old
            .parents
            .iter()
            .all(|parent| target(&expected, parent).as_ref() == Some(parent))
        {
            new.parents = old.parents.clone();
        }

        let none = Files::new();
        let files = |id: &String| &world.commits[id].files;
        let was_empty = match &old.parents[..] {
            [] => old.files.is_empty(),
            [parent] => old.files == *files(parent),
            _ => false,
        };
        let is_empty = match &new.parents[..] {
            [] => new.files == none,
            [parent] => new.files == *files(parent),
            _ => false,
        };
        if is_empty && !was_empty {
            expected.emptied.insert(id.clone());
            if drop_emptied {
                expected.commits.insert(id.clone(), Vec::new());
                expected
                    .moved
                    .insert(id.clone(), new.parents.first().cloned());
                dropped.insert(id);
                continue;
            }
        }
        record(world, &mut expected, id, &old, new);
    }
    expected
}

fn record(world: &mut World, expected: &mut Expected, id: String, old: &Commit, mut new: Commit) {
    if new == *old {
        return;
    }
    without_signature(&mut new);
    if new.parents != old.parents {
        without_merged_tags(&mut new);
    }
    let new_id = new.store(&mut world.store);
    world.commits.insert(new_id.clone(), new);
    expected.commits.insert(id.clone(), vec![new_id.clone()]);
    expected.moved.insert(id, Some(new_id));
}

/// A change as git lists it, with detection of renames.
pub struct Listed {
    pub path: Vec<u8>,
    /// The previous path of a renamed file.
    pub source: Option<Vec<u8>>,
    pub old: Option<File>,
    pub new: Option<File>,
}

pub fn list_changes(world: &World, repo: &TestRepo, id: &str) -> Vec<Listed> {
    let commit = &world.commits[id];
    let none = Files::new();
    let before = commit
        .parents
        .first()
        .map_or(&none, |id| &world.commits[id].files);
    let after = &commit.files;
    let script = repo.run(&[
        "diff-tree",
        "--root",
        "-r",
        "-M",
        "--name-status",
        "--no-commit-id",
        id,
    ]);
    // Paths are quoted here: only the renames are needed, found again by content.
    let mut renamed: Vec<(Vec<u8>, Vec<u8>)> = Vec::new();
    for line in script.lines().filter(|line| line.starts_with('R')) {
        let names: Vec<&str> = line.split('\t').collect();
        let find = |files: &Files, quoted: &str| {
            files
                .keys()
                .find(|path| quote(path) == quoted)
                .unwrap()
                .clone()
        };
        renamed.push((find(before, names[1]), find(after, names[2])));
    }
    let mut list = Vec::new();
    let paths: BTreeSet<&Vec<u8>> = before.keys().chain(after.keys()).collect();
    for path in paths {
        let (old, new) = (before.get(path).cloned(), after.get(path).cloned());
        if old == new || renamed.iter().any(|(source, _)| source == path) && new.is_none() {
            continue;
        }
        let source = renamed
            .iter()
            .find(|(_, target)| target == path)
            .map(|(source, _)| source);
        list.push(Listed {
            path: path.clone(),
            source: source.cloned(),
            old: source.map_or(old, |source| before.get(source).cloned()),
            new,
        });
    }
    list
}

pub fn quote(path: &[u8]) -> String {
    let mut out = String::new();
    let mut is_special = false;
    for byte in path {
        let escaped = match byte {
            b'\n' => "\\n".to_owned(),
            b'\t' => "\\t".to_owned(),
            b'"' => "\\\"".to_owned(),
            b'\\' => "\\\\".to_owned(),
            b' '..=b'~' => {
                out.push(*byte as char);
                continue;
            }
            _ => format!("\\{byte:03o}"),
        };
        is_special = true;
        out.push_str(&escaped);
    }
    if is_special {
        format!("\"{out}\"")
    } else {
        out
    }
}

/// Makes the listed changes of these paths in `files`, or undoes them.
fn select(files: &Files, listed: &[Listed], paths: &[Vec<u8>], undo: bool) -> Files {
    let mut new = files.clone();
    for change in listed.iter().filter(|change| paths.contains(&change.path)) {
        let source = change.source.as_ref().unwrap_or(&change.path);
        let (from, to) = match undo {
            true => ((&change.path, &change.new), (source, &change.old)),
            false => ((source, &change.old), (&change.path, &change.new)),
        };
        if from.1.is_some() {
            new.remove(from.0);
        }
        if let Some(file) = to.1 {
            new.insert(to.0.clone(), file.clone());
        }
    }
    new
}

fn has_clashes(files: &Files) -> bool {
    crate::world::without_clashes(files.clone()) != *files
}

/// Merges by file, then by line for the files changed on both sides.
fn three_way(
    world: &mut World,
    repo: &TestRepo,
    base: &Files,
    ours: &Files,
    theirs: &Files,
) -> Result<Files, bool> {
    let mut merged = Files::new();
    let mut is_hard = false;
    let mut has_conflict = false;
    let paths: BTreeSet<&Vec<u8>> = base
        .keys()
        .chain(ours.keys())
        .chain(theirs.keys())
        .collect();
    for path in paths {
        let [base, ours, theirs] = [base, ours, theirs].map(|files| files.get(path));
        let result = if ours == base || ours == theirs {
            theirs.cloned()
        } else if theirs == base {
            ours.cloned()
        } else {
            is_hard = true;
            let merged = merge_lines(world, repo, base, ours, theirs);
            has_conflict |= merged.is_none();
            merged
        };
        if let Some(file) = result {
            merged.insert(path.clone(), file);
        }
    }
    if has_clashes(&merged) {
        (is_hard, has_conflict) = (true, true);
    }
    // Then the merge of git would follow renames, which this does not.
    let deletes = |files: &Files| base.keys().any(|path| !files.contains_key(path));
    if is_hard && (deletes(ours) || deletes(theirs)) {
        return Err(false);
    }
    if has_conflict { Err(true) } else { Ok(merged) }
}

fn merge_lines(
    world: &mut World,
    repo: &TestRepo,
    base: Option<&File>,
    ours: Option<&File>,
    theirs: Option<&File>,
) -> Option<File> {
    let (base, ours, theirs) = (base?, ours?, theirs?);
    if [base, ours, theirs]
        .iter()
        .any(|file| !file.0.starts_with("100"))
    {
        return None;
    }
    let mode = if ours.0 == base.0 { theirs.0 } else { ours.0 };
    if ours.1 == base.1 || ours.1 == theirs.1 {
        return Some((mode, theirs.1.clone()));
    }
    if theirs.1 == base.1 {
        return Some((mode, ours.1.clone()));
    }
    let directory = tempfile::tempdir().unwrap();
    let names = [(ours, "ours"), (base, "base"), (theirs, "theirs")].map(|(file, name)| {
        let path = directory.path().join(name);
        fs::write(&path, world.store.data(&file.1)).unwrap();
        path.to_str().unwrap().to_owned()
    });
    let status = repo.try_run(&["merge-file", "-q", &names[0], &names[1], &names[2]]);
    (status.code == 0).then(|| (mode, world.store.add("blob", fs::read(&names[0]).unwrap())))
}

fn clean(message: &str) -> String {
    let mut lines: Vec<&str> = message.lines().map(str::trim_ascii_end).collect();
    lines.dedup_by(|a, b| a.is_empty() && b.is_empty());
    format!("{}\n", lines.join("\n").trim_matches('\n'))
}

fn with_message(commit: &mut Commit, message: &str) {
    let old = std::str::from_utf8(&commit.body).ok().map(clean);
    if old != Some(clean(message)) {
        commit.body = clean(message).into_bytes();
    }
}

fn with_date(person: &[u8], date: &str) -> Vec<u8> {
    let end = person.iter().rposition(|byte| *byte == b'>').unwrap();
    [&person[..=end], b" ", date.as_bytes()].concat()
}

/// `scope` are the commits that refs that move contain: only those can conflict.
pub fn edit(
    world: &mut World,
    repo: &TestRepo,
    edit: &Edit,
    scope: &BTreeSet<String>,
    committer: Option<&str>,
    drop_emptied: bool,
) -> Result<Expected, Refusal> {
    let mut expected = Expected::default();
    let refused = |id: &String, is_certain: bool| match is_certain {
        true => Refusal::Conflict(id.clone()),
        false => Refusal::Unknown,
    };
    let none = Files::new();
    let start = match edit {
        Edit::Metadata { commit, .. } | Edit::Drop(commit) | Edit::Split(commit, ..) => commit,
        Edit::Move { from, to, .. } if world.is_ancestor(to, from) => to,
        Edit::Move { from, .. } => from,
    };
    // Files decided by the edit.
    let mut fixed: HashMap<String, Files> = HashMap::new();
    if let Edit::Move { from, to, paths } = edit {
        let listed = list_changes(world, repo, from);
        let files = world.commits[from].files.clone();
        let without = select(&files, &listed, paths, true);
        if has_clashes(&without) {
            return Err(Refusal::Unknown);
        }
        if start == to {
            let ours = world.commits[to].files.clone();
            // Git follows renames even in files that this rewrite does not change.
            let deletes = |files: &Files| without.keys().any(|path| !files.contains_key(path));
            if deletes(&ours) || deletes(&files) {
                return Err(Refusal::Unknown);
            }
            let with = three_way(world, repo, &without, &ours, &files)
                .map_err(|is_certain| refused(to, is_certain))?;
            fixed.insert(to.clone(), with);
            fixed.insert(from.clone(), files);
        } else {
            fixed.insert(from.clone(), without);
            fixed.insert(to.clone(), world.commits[to].files.clone());
        }
    }

    // The files that stand for those of each commit from now on, and the commits themselves.
    let mut now: HashMap<String, (Files, Vec<String>)> = HashMap::new();
    for id in world.order.clone() {
        if !scope.contains(&id) || !world.is_ancestor(start, &id) {
            continue;
        }
        let old = world.commits[&id].clone();
        let standing = |id: &String| match now.get(id) {
            Some(found) => found.clone(),
            None => (world.commits[id].files.clone(), vec![id.clone()]),
        };
        let mut parents: Vec<String> = Vec::new();
        for parent in old.parents.iter().flat_map(|id| standing(id).1) {
            if !parents.contains(&parent) {
                parents.push(parent);
            }
        }
        if let Edit::Drop(dropped) = edit
            && *dropped == id
        {
            let files = old
                .parents
                .first()
                .map_or(none.clone(), |id| standing(id).0);
            expected.commits.insert(id.clone(), Vec::new());
            expected.moved.insert(id.clone(), parents.first().cloned());
            now.insert(id, (files, parents));
            continue;
        }
        let mut commit = old.clone();
        let is_ascii = committer.is_none_or(str::is_ascii);
        let writes_text = match edit {
            Edit::Metadata {
                message, author, ..
            } => message.is_some() || author.is_some(),
            Edit::Split(..) => true,
            _ => false,
        };
        if !is_ascii || (id == *start && writes_text) {
            commit = converted(&commit).unwrap_or(commit);
        }
        if let Some(committer) = committer {
            commit.committer = committer.as_bytes().to_vec();
        }
        without_signature(&mut commit);

        if let Edit::Split(split, parts, rest) = edit
            && *split == id
        {
            let before = old
                .parents
                .first()
                .map_or(&none, |id| &world.commits[id].files);
            let before = before.clone();
            let listed = list_changes(world, repo, &id);
            let mut chosen: Vec<Vec<u8>> = Vec::new();
            let mut new = Vec::new();
            for (message, paths) in parts {
                chosen.extend(paths.iter().cloned());
                let files = select(&before, &listed, &chosen, false);
                if has_clashes(&files) {
                    return Err(Refusal::Unknown);
                }
                let mut part = Commit {
                    files,
                    parents,
                    ..commit.clone()
                };
                with_message(&mut part, message);
                let part_id = part.store(&mut world.store);
                world.commits.insert(part_id.clone(), part);
                parents = vec![part_id.clone()];
                new.push(part_id);
            }
            if world.commits[&parents[0]].files != old.files {
                let mut last = Commit { parents, ..commit };
                if let Some(rest) = rest {
                    with_message(&mut last, rest);
                }
                let last_id = last.store(&mut world.store);
                world.commits.insert(last_id.clone(), last);
                parents = vec![last_id.clone()];
                new.push(last_id);
            }
            expected.commits.insert(id.clone(), new);
            expected.moved.insert(id.clone(), parents.first().cloned());
            now.insert(id, (old.files, parents));
            continue;
        }

        let mut files = old.files.clone();
        match fixed.get(&id) {
            Some(fixed) => files = fixed.clone(),
            None => {
                let standing: Vec<Files> = old
                    .parents
                    .iter()
                    .map(|parent| standing(parent).0)
                    .collect();
                for (parent, ours) in old.parents.iter().zip(standing) {
                    let base = world.commits[parent].files.clone();
                    if ours != base {
                        files = three_way(world, repo, &base, &ours, &files)
                            .map_err(|is_certain| refused(&id, is_certain))?;
                    }
                }
            }
        }
        if let Edit::Metadata {
            commit: edited,
            message,
            author,
            author_date,
            committer_date,
        } = edit
            && *edited == id
        {
            if let Some(message) = message {
                with_message(&mut commit, message);
            }
            if let Some((name, email)) = author {
                let date = split_person(&commit.author)
                    .unwrap()
                    .2
                    .trim_ascii_start()
                    .to_vec();
                commit.author = [format!("{name} <{email}> ").as_bytes(), &date].concat();
                commit.author.truncate(commit.author.trim_ascii_end().len());
            }
            if let Some(date) = author_date {
                commit.author = with_date(&commit.author, date);
            }
            if let Some(date) = committer_date {
                commit.committer = with_date(&commit.committer, date);
            }
        }
        let was_empty = match &old.parents[..] {
            [] => old.files.is_empty(),
            [parent] => old.files == world.commits[parent].files,
            _ => false,
        };
        let is_empty = match &parents[..] {
            [] => files.is_empty(),
            [parent] => files == world.commits[parent].files,
            _ => false,
        };
        if is_empty && !was_empty {
            expected.emptied.insert(id.clone());
            if drop_emptied {
                expected.commits.insert(id.clone(), Vec::new());
                expected.moved.insert(id.clone(), parents.first().cloned());
                now.insert(id, (files, parents));
                continue;
            }
        }
        if parents != old.parents {
            without_merged_tags(&mut commit);
        }
        commit.files = files.clone();
        commit.parents = parents;
        let new_id = commit.store(&mut world.store);
        world.commits.insert(new_id.clone(), commit);
        expected.commits.insert(id.clone(), vec![new_id.clone()]);
        expected.moved.insert(id.clone(), Some(new_id.clone()));
        now.insert(id, (files, vec![new_id]));
    }
    Ok(expected)
}

/// Where a ref goes: through tags, which are rewritten too.
pub fn target(world: &mut World, expected: &Expected, filter: &Filter, id: &str) -> Option<String> {
    let Some(tag) = world.tags.get(id).cloned() else {
        return expected
            .moved
            .get(id)
            .cloned()
            .unwrap_or(Some(id.to_owned()));
    };
    let mut new = tag.clone();
    new.object = target(world, expected, filter, &tag.object)?;
    new.tagger = tag.tagger.as_ref().map(|tagger| filter.person(tagger));
    new.text = filter.text(&tag.text);
    if new.object == tag.object && new.tagger == tag.tagger && new.text == tag.text {
        return Some(id.to_owned());
    }
    new.signature = "";
    Some(new.store(&mut world.store))
}
