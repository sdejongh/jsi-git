//! Changing all commits: removing files, replacing text, correcting authors, moving directories.
//!
//! This is an engine of its own, the same whatever is installed. The candidates were:
//! - `git filter-repo`: ends with `git reset --hard`, even with `--partial`, which loses local
//!   changes; does not check that refs are where they were expected; needs Python; reads secrets
//!   from a file. Used only where it is installed, it would give other results than the fallback:
//!   it rebuilds all commits from an export that lacks some of their headers, so even commits
//!   that need no change can get another id. The plan shown to the user could not be exact.
//! - `git fast-export | git fast-import`: lacks the same headers, and describes each commit by
//!   its files, so a change of directory lists all files of all commits.
//! - `git filter-branch`: starts several processes per commit, and its documentation advises
//!   against using it.
//!
//! Here, commits and trees are rewritten directly. Each distinct directory and file is processed
//! once, commits before the first change keep their id and signature, everything that is not
//! changed on purpose keeps every byte, and secrets never leave this process. The plan runs the
//! same code as the execution, so it announces the exact result.

use std::collections::{BTreeSet, HashMap, HashSet};

use super::{
    DirectoryChange, EmptiedCommits, HistoryFilter, IdentityChange, RewriteRefusal, Step, Stop,
    edit::{Rewritten, check_ident, to_utf8},
    objects::{
        Entry, Headed, Ident, Kind, Mode, Objects, Oid, out_of_order, parse_tree, write_tree,
    },
    pattern::{PathPattern, Replacer},
    trees::{self, Done, Slot, Visitor},
};
use crate::{
    error::{GitError, Result},
    path::RepoPath,
    runner::Progress,
};

/// Commits processed together.
const BATCH: usize = 2_000;

/// Paths listed in a plan.
const MAX_PATHS: usize = 1_000;

/// Some of the files concerned by a change, by path.
#[derive(Default)]
pub(super) struct Paths {
    pub list: BTreeSet<RepoPath>,
    pub is_truncated: bool,
}

impl Paths {
    fn add(&mut self, path: Vec<u8>) {
        let path = RepoPath::from_git(path);
        if self.list.len() < MAX_PATHS {
            self.list.insert(path);
        } else if !self.list.contains(&path) {
            self.is_truncated = true;
        }
    }
}

/// Files that a filter changed, and those it could not.
#[derive(Default)]
pub(super) struct Report {
    /// Files or directories removed from some commits.
    pub removed: Paths,
    /// Files where text was replaced.
    pub replaced: Paths,
    /// Binary files containing text to replace.
    pub skipped: Paths,
}

/// Replaces names and emails, and text in messages. Shared by commits and tags.
pub(super) struct TextFilter<'a> {
    identities: Vec<&'a IdentityChange>,
    replacer: Option<Replacer>,
}

impl<'a> TextFilter<'a> {
    pub fn new(filter: &'a HistoryFilter) -> Result<Self> {
        for change in &filter.identities {
            if change.name.is_none() && change.email.is_none() {
                return Err(GitError::invalid(
                    "a change of identity needs the name or the email to look for",
                ));
            }
            if change.new_name.is_none() && change.new_email.is_none() {
                return Err(GitError::invalid(
                    "a change of identity needs a new name or a new email",
                ));
            }
            check_ident("name", change.new_name.as_deref().unwrap_or_default())?;
            check_ident("email", change.new_email.as_deref().unwrap_or_default())?;
        }
        let mut identities: Vec<_> = filter.identities.iter().collect();
        // The most specific first, as in a mailmap.
        identities.sort_by_key(|change| change.name.is_none() || change.email.is_none());
        let replacer = Replacer::new(&filter.replace_text)?;
        Ok(Self {
            identities,
            replacer: (!replacer.is_empty()).then_some(replacer),
        })
    }

    fn is_empty(&self) -> bool {
        self.identities.is_empty() && self.replacer.is_none()
    }

    /// Returns whether something changed.
    pub fn apply(&self, object: &mut Headed) -> bool {
        let mut changed = false;
        for header in ["author", "committer", "tagger"] {
            let Some(ident) = object.get(header).and_then(Ident::parse) else {
                continue;
            };
            let Some(change) = self.identities.iter().find(|change| change.matches(&ident)) else {
                continue;
            };
            let mut new = ident.clone();
            if let Some(name) = &change.new_name {
                new.set_name(name.trim().as_bytes());
            }
            if let Some(email) = &change.new_email {
                new.email = email.trim().as_bytes().to_vec();
            }
            if new != ident {
                object.set(header, &new.to_bytes());
                changed = true;
            }
        }
        if let Some(replacer) = &self.replacer
            && let Some(body) = object
                .body
                .as_deref()
                .and_then(|body| replacer.replace(body))
        {
            object.body = Some(body);
            changed = true;
        }
        if let Some(replacer) = &self.replacer
            && object
                .get("mergetag")
                .is_some_and(|tag| replacer.replace(tag).is_some())
        {
            // Its signature would not match any more.
            object.remove("mergetag");
            changed = true;
        }
        changed
    }
}

impl IdentityChange {
    fn matches(&self, ident: &Ident) -> bool {
        let is_same = |wanted: &Option<String>, actual: &[u8]| {
            wanted.as_ref().is_none_or(|wanted| {
                String::from_utf8_lossy(actual).to_lowercase() == wanted.trim().to_lowercase()
            })
        };
        is_same(&self.name, ident.name()) && is_same(&self.email, &ident.email)
    }
}

/// Removes entries and replaces contents. The place of a directory is its index.
struct Contents<'a> {
    remove: &'a [PathPattern],
    max_bytes: Option<u64>,
    replacer: Option<&'a Replacer>,
    /// Paths of the directories, ending with `/`, except the root.
    directories: Vec<Vec<u8>>,
    indices: HashMap<Vec<u8>, usize>,
    /// Files that are removed (`None`) or replaced. The others are unchanged.
    blobs: HashMap<Oid, Option<Oid>>,
    seen: HashSet<Oid>,
    binary: HashSet<Oid>,
    empty_blob: Oid,
    report: Report,
}

impl Contents<'_> {
    fn directory(&mut self, path: Vec<u8>) -> usize {
        if let Some(index) = self.indices.get(&path) {
            return *index;
        }
        self.directories.push(path.clone());
        self.indices.insert(path, self.directories.len() - 1);
        self.directories.len() - 1
    }

    fn reads_files(&self) -> bool {
        self.max_bytes.is_some() || self.replacer.is_some()
    }

    fn is_empty(&self) -> bool {
        self.remove.is_empty() && !self.reads_files()
    }
}

impl Visitor for Contents<'_> {
    type Place = usize;

    fn visit(&mut self, place: &usize, entries: Vec<Entry>) -> Vec<Slot<usize>> {
        let prefix = self.directories[*place].clone();
        let mut slots = Vec::with_capacity(entries.len());
        for entry in entries {
            let is_tree = entry.mode.is_tree();
            let mut path = [&prefix[..], &entry.name].concat();
            if self
                .remove
                .iter()
                .any(|pattern| pattern.matches(&path, is_tree))
            {
                self.report.removed.add(path);
                continue;
            }
            if is_tree {
                path.push(b'/');
                if self.reads_files()
                    || self
                        .remove
                        .iter()
                        .any(|pattern| pattern.can_match_under(&path))
                {
                    slots.push(Slot::Tree {
                        place: self.directory(path),
                        name: entry.name,
                        mode: entry.mode,
                        oid: Some(entry.oid),
                    });
                    continue;
                }
            } else if entry.mode.is_blob() && self.reads_files() {
                slots.push(Slot::Blob(entry));
                continue;
            }
            slots.push(Slot::Keep(entry));
        }
        slots
    }

    async fn prepare(&mut self, objects: &mut Objects, mut blobs: Vec<Oid>) -> Result<()> {
        blobs.retain(|oid| self.seen.insert(*oid));
        if blobs.is_empty() {
            return Ok(());
        }
        let info = objects.info(&blobs).await?;
        let mut to_read = Vec::new();
        for (oid, info) in blobs.into_iter().zip(info) {
            let Some((_, size)) = info else {
                return Err(GitError::new(
                    crate::GitErrorKind::CorruptRepository,
                    format!("object {oid} is missing"),
                ));
            };
            if self.max_bytes.is_some_and(|max| size > max) {
                self.blobs.insert(oid, None);
            } else {
                to_read.push((oid, size));
            }
        }
        let Some(replacer) = self.replacer else {
            return Ok(());
        };
        let mut rest = &to_read[..];
        while !rest.is_empty() {
            let (batch, after) = rest.split_at(rest.len().min(1_000));
            rest = after;
            let mut replaced = Vec::new();
            objects
                .read_sized(batch, |oid, content| {
                    // The rule of git: a NUL near the start. Changing the length of parts of such a
                    // file would damage it.
                    if content[..content.len().min(8_000)].contains(&0) {
                        if replacer.is_in_binary(content) {
                            self.binary.insert(oid);
                        }
                    } else if let Some(new) = replacer.replace(content) {
                        replaced.push((oid, new));
                    }
                    Ok(())
                })
                .await?;
            for (oid, content) in replaced {
                let new = objects.add(Kind::Blob, content)?;
                self.blobs.insert(oid, Some(new));
            }
            objects.flush_if_large().await?;
        }
        Ok(())
    }

    fn blob(&mut self, place: &usize, entry: Entry) -> Option<Entry> {
        let path = || [&self.directories[*place][..], &entry.name].concat();
        match self.blobs.get(&entry.oid) {
            None => {
                if self.binary.contains(&entry.oid) {
                    self.report.skipped.add(path());
                }
                Some(entry)
            }
            Some(None) => {
                self.report.removed.add(path());
                None
            }
            // A symbolic link must lead somewhere: git could not create it.
            Some(Some(oid)) if entry.mode.is_link() && *oid == self.empty_blob => {
                self.report.removed.add(path());
                None
            }
            Some(Some(oid)) => {
                self.report.replaced.add(path());
                Some(Entry { oid: *oid, ..entry })
            }
        }
    }
}

/// What an old commit became.
#[derive(Clone, Copy)]
struct Outcome {
    /// The commit that takes its place, which is that of a parent if it was removed.
    new: Option<Oid>,
    is_removed: bool,
    old_tree: Oid,
    new_tree: Oid,
}

/// A history, to find ancestors in it.
#[derive(Default)]
struct Graph {
    /// Distance to the root, and parents.
    commits: HashMap<Oid, (u32, Vec<Oid>)>,
}

impl Graph {
    fn add(&mut self, oid: Oid, parents: &[Oid]) {
        let generation = parents
            .iter()
            .filter_map(|parent| Some(self.commits.get(parent)?.0 + 1))
            .max()
            .unwrap_or(0);
        self.commits.insert(oid, (generation, parents.to_vec()));
    }

    fn is_ancestor(&self, ancestor: Oid, of: Oid) -> bool {
        let generation = |oid: &Oid| self.commits.get(oid).map_or(0, |commit| commit.0);
        let limit = generation(&ancestor);
        let mut seen = HashSet::from([of]);
        let mut stack = vec![of];
        while let Some(oid) = stack.pop() {
            if oid == ancestor {
                return true;
            }
            let parents = self.commits.get(&oid).map_or(&[][..], |commit| &commit.1);
            stack.extend(
                parents
                    .iter()
                    .filter(|parent| generation(parent) >= limit)
                    .filter(|parent| seen.insert(**parent)),
            );
        }
        false
    }
}

/// Computes and stores the new commits reachable from `tips`.
pub(super) async fn run(
    objects: &mut Objects,
    tips: &[Oid],
    filter: &HistoryFilter,
    text: &TextFilter<'_>,
    emptied: EmptiedCommits,
    shallow: &HashSet<Oid>,
) -> Step<(Rewritten, Report)> {
    let subdirectory = match &filter.directory {
        Some(DirectoryChange::Extract { path } | DirectoryChange::MoveInto { path }) => {
            let path = path.as_bytes();
            path.strip_suffix(b"/").unwrap_or(path).to_vec()
        }
        None => Vec::new(),
    };
    let is_extraction = matches!(filter.directory, Some(DirectoryChange::Extract { .. }));
    let mut contents = Contents {
        remove: &filter.remove_paths,
        max_bytes: filter.remove_larger_than,
        replacer: text.replacer.as_ref(),
        directories: Vec::new(),
        indices: HashMap::new(),
        blobs: HashMap::new(),
        seen: HashSet::new(),
        binary: HashSet::new(),
        empty_blob: objects.id_of(Kind::Blob, b"")?,
        report: Report::default(),
    };
    if contents.is_empty() && text.is_empty() && filter.directory.is_none() {
        return Err(GitError::invalid("no change is requested").into());
    }
    // The directory to extract can be removed itself, or one that contains it.
    let ends = (0..=subdirectory.len())
        .filter(|end| *end == subdirectory.len() || subdirectory[*end] == b'/');
    let removed = ends
        .map(|end| &subdirectory[..end])
        .find(|path| {
            filter
                .remove_paths
                .iter()
                .any(|remove| remove.matches(path, true))
        })
        .filter(|_| is_extraction);
    if let Some(path) = removed {
        contents.report.removed.add(path.to_vec());
    }
    let root = contents.directory(if is_extraction {
        [&subdirectory[..], b"/"].concat()
    } else {
        Vec::new()
    });

    let empty = objects.id_of(Kind::Tree, b"")?;
    let order = objects.history(tips).await?;
    let mut rewritten = Rewritten::default();
    let mut outcomes: HashMap<Oid, Outcome> = HashMap::with_capacity(order.len());
    let mut graph = Graph::default();
    let mut old_graph = Graph::default();
    let mut done = Done::new();
    for (index, batch) in order.chunks(BATCH).enumerate() {
        objects.git.check_cancelled()?;
        objects.git.report(Progress {
            phase: "Rewriting commits".to_owned(),
            remote: false,
            percent: Some((index * BATCH * 100 / order.len()) as u8),
            current: Some((index * BATCH) as u64),
            total: Some(order.len() as u64),
            throughput: None,
            done: false,
        });
        let mut commits = HashMap::with_capacity(batch.len());
        objects
            .read(batch, |oid, data| {
                commits.insert(oid, Headed::parse(data));
                Ok(())
            })
            .await?;
        // Names and texts are compared in UTF-8.
        let legacy: Vec<Oid> = batch
            .iter()
            .filter(|oid| !text.is_empty() && commits[*oid].legacy_encoding().is_some())
            .copied()
            .collect();
        let converted: HashMap<Oid, Headed> = to_utf8(objects, &legacy, &commits)
            .await?
            .into_iter()
            .filter_map(|(oid, commit)| Some((oid, commit?)))
            .collect();

        let mut roots: Vec<Option<Oid>> = Vec::with_capacity(batch.len());
        for oid in batch {
            roots.push(Some(commits[oid].tree()?));
        }
        if removed.is_some() {
            roots.fill(None);
        } else if is_extraction {
            roots = enter(objects, roots, &subdirectory).await?;
        }
        if !contents.is_empty() {
            let keys = roots.iter().flatten().map(|tree| (root, Some(*tree)));
            trees::rewrite(objects, &mut contents, &mut done, keys).await?;
        }

        for (oid, tree) in batch.iter().zip(roots) {
            let old = &commits[oid];
            let old_tree = old.tree()?;
            let old_parents = old.parents()?;
            if !shallow.contains(oid)
                && let Some(parent) = old_parents.iter().find(|id| !outcomes.contains_key(*id))
            {
                return Err(out_of_order(oid, parent).into());
            }
            let mut new_tree = tree.filter(|tree| *tree != empty);
            if !contents.is_empty() {
                new_tree = new_tree.and_then(|tree| done.get(&(root, Some(tree))).copied()?);
            }
            if let (Some(tree), Some(DirectoryChange::MoveInto { .. })) =
                (new_tree, &filter.directory)
            {
                new_tree = Some(wrap(objects, tree, &subdirectory)?);
            }
            let new_tree = match new_tree {
                Some(tree) => tree,
                None => objects.empty_tree()?,
            };

            // Each new parent, with the old one it comes from.
            let mut from: Vec<(Oid, Oid)> = Vec::with_capacity(old_parents.len());
            for parent in &old_parents {
                if let Some(new) = outcomes.get(parent).and_then(|outcome| outcome.new)
                    && !from.iter().any(|(known, _)| *known == new)
                {
                    from.push((new, *parent));
                }
            }
            // When the commits of a branch were removed, its merge can have nothing left to merge.
            // But a merge that could have been a fast-forward from the start was wanted.
            if from.len() > 1 {
                let all = from.clone();
                from.retain(|(new, old)| {
                    let is_removed = outcomes.get(old).is_some_and(|old| old.is_removed);
                    !is_removed
                        || !all.iter().any(|(other, old_other)| {
                            other != new
                                && graph.is_ancestor(*new, *other)
                                && !old_graph.is_ancestor(*old, *old_other)
                        })
                });
            }
            let mut parents: Vec<Oid> = from.into_iter().map(|(new, _)| new).collect();
            if old_parents
                .iter()
                .all(|parent| outcomes.get(parent).and_then(|new| new.new) == Some(*parent))
            {
                // Some tools wrote the same parent twice. Not ours to clean.
                parents.clone_from(&old_parents);
            }
            old_graph.add(*oid, &old_parents);

            let was_empty = match old_parents[..] {
                [] => old_tree == empty,
                [parent] => outcomes
                    .get(&parent)
                    .is_some_and(|parent| parent.old_tree == old_tree),
                _ => false,
            };
            let is_empty = match parents[..] {
                [] => new_tree == empty,
                [parent] => old_parents
                    .iter()
                    .filter_map(|old| outcomes.get(old))
                    .any(|old| old.new == Some(parent) && old.new_tree == new_tree),
                _ => false,
            };
            // A merge that still merges is never empty.
            if is_empty && !was_empty {
                rewritten.emptied.push(*oid);
            }
            let new = if is_empty && !was_empty && emptied == EmptiedCommits::Drop {
                None
            } else {
                let mut new = old.clone();
                match converted.get(oid) {
                    Some(converted) => {
                        let mut converted = converted.clone();
                        if text.apply(&mut converted) {
                            new = converted;
                        }
                    }
                    None => {
                        text.apply(&mut new);
                    }
                }
                if parents != old_parents {
                    new.remove("mergetag");
                    new.set_parents(&parents);
                }
                if new_tree != old_tree {
                    new.set("tree", new_tree.to_string().as_bytes());
                }
                if new == *old {
                    Some(*oid)
                } else {
                    if shallow.contains(oid) {
                        return Err(Stop::Refused(RewriteRefusal::ShallowBoundary {
                            commit: oid.to_string(),
                        }));
                    }
                    new.unsign();
                    Some(objects.add(Kind::Commit, new.to_bytes())?)
                }
            };
            if let Some(new) = new {
                graph.add(new, &parents);
            }
            if new != Some(*oid) {
                rewritten.signed += u32::from(old.is_signed());
                rewritten.commits.push((*oid, new.into_iter().collect()));
                rewritten
                    .moved
                    .insert(*oid, new.or(parents.first().copied()));
            }
            outcomes.insert(
                *oid,
                Outcome {
                    new: new.or(parents.first().copied()),
                    is_removed: new.is_none(),
                    old_tree,
                    new_tree,
                },
            );
        }
        objects.flush_if_large().await?;
    }
    objects.flush().await?;
    Ok((rewritten, contents.report))
}

/// Finds a directory in many trees. `None` for those that do not have it.
async fn enter(
    objects: &Objects,
    mut trees: Vec<Option<Oid>>,
    directory: &[u8],
) -> Result<Vec<Option<Oid>>> {
    for name in directory.split(|byte| *byte == b'/') {
        let mut oids: Vec<Oid> = trees.iter().flatten().copied().collect();
        oids.sort_unstable();
        oids.dedup();
        let mut children = HashMap::new();
        let format = objects.format;
        objects
            .read(&oids, |oid, data| {
                let child = parse_tree(format, data)?
                    .into_iter()
                    .find(|entry| entry.name == name && entry.mode.is_tree());
                children.insert(oid, child.map(|child| child.oid));
                Ok(())
            })
            .await?;
        for tree in &mut trees {
            *tree = tree.and_then(|oid| children.get(&oid).copied().flatten());
        }
    }
    Ok(trees)
}

/// Puts a tree in a directory, which is otherwise empty.
fn wrap(objects: &mut Objects, mut tree: Oid, directory: &[u8]) -> Result<Oid> {
    for name in directory.rsplit(|byte| *byte == b'/') {
        let entry = Entry {
            mode: Mode::TREE,
            name: name.to_vec(),
            oid: tree,
        };
        tree = objects.add(Kind::Tree, write_tree(&[entry]))?;
    }
    Ok(tree)
}
