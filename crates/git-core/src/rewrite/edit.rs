//! Changing one commit, and replaying its descendants.
//!
//! What a rewritten commit changes in its tree is carried over to its children, as a list of
//! paths. Most commits do not touch these paths, so their new tree is known without merging
//! anything. For the others, `git merge-tree` does a real merge, with detection of renames,
//! without index nor worktree.
//!
//! This rather than `git replay` or `git history`, even where they are installed:
//! - both refuse a history that contains merges, which is most histories;
//! - both only print where the refs go, and not which commit replaces which;
//! - `replay` announces that its behaviour may change, and `history` can only reword and split;
//! - they use the same merge code as `merge-tree`, which exists in all supported versions. So
//!   there would be a second path to test, for the same result.
//!
//! **Merges** among the descendants keep how they were resolved: what changed in each parent is
//! applied to the result of the merge, instead of merging again.

use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    sync::Arc,
};

use super::{
    CommitChange, CommitDate, CommitMetadata, CommitPart, EmptiedCommits, Identity, RewriteRefusal,
    Step, Stop,
    objects::{Headed, Ident, Kind, Mode, Objects, Oid, out_of_order},
    trees::{self, Changes, Edits, File},
};
use crate::{
    diff::{self, DiffOptions, DiffTarget, FileChange},
    error::{GitError, GitErrorKind, Result},
    parse::split_once,
    path::RepoPath,
    runner::{Git, Progress},
    stage::{PartialChange, SelectedLines},
    status::ChangeKind,
    validate::Revision,
};

/// Commits replaced by others.
#[derive(Default)]
pub(super) struct Rewritten {
    /// Each old commit with those that replace it, parents first. None if it is dropped.
    pub commits: Vec<(Oid, Vec<Oid>)>,
    /// The commit a ref to an old commit moves to. `None` if no commit remains.
    pub moved: HashMap<Oid, Option<Oid>>,
    /// Commits that no longer change anything, although they did before.
    pub emptied: Vec<Oid>,
    pub signed: u32,
}

/// What to do, with resolved commits.
pub(super) enum Edit<'a> {
    Metadata(Oid, &'a CommitMetadata),
    Drop(Oid),
    Split(Oid, &'a [CommitPart], Option<&'a str>),
    Move {
        from: Oid,
        to: Oid,
        changes: &'a [CommitChange],
        /// Whether `to` is an ancestor of `from`, rather than a descendant.
        backwards: bool,
    },
}

impl Edit<'_> {
    /// The oldest commit that changes. All the others descend from it.
    pub fn start(&self) -> Oid {
        match self {
            Self::Metadata(oid, _) | Self::Drop(oid) | Self::Split(oid, ..) => *oid,
            Self::Move {
                from,
                to,
                backwards,
                ..
            } => {
                if *backwards {
                    *to
                } else {
                    *from
                }
            }
        }
    }

    /// Whether a message or a name comes from the user.
    fn writes_text(&self) -> bool {
        match self {
            Self::Metadata(_, changes) => changes.message.is_some() || changes.author.is_some(),
            Self::Split(..) => true,
            Self::Drop(_) | Self::Move { .. } => false,
        }
    }

    /// The commits whose content is chosen by the user, which cannot be merges.
    fn targets(&self) -> Vec<Oid> {
        match self {
            Self::Metadata(..) => vec![],
            Self::Drop(oid) | Self::Split(oid, ..) => vec![*oid],
            Self::Move { from, to, .. } => vec![*from, *to],
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Parent {
    Old(Oid),
    /// Index in [`Replay::nodes`].
    New(usize),
}

/// A commit to create.
struct Node {
    commit: Headed,
    parents: Vec<Parent>,
    /// A known tree, and what changes in it.
    tree: (Oid, Arc<Changes>),
}

/// What stands for an old commit from now on.
#[derive(Clone)]
struct Place {
    /// Usually one commit. For a dropped commit, its own parents.
    parents: Vec<Parent>,
    /// From the old tree to the new one.
    changes: Arc<Changes>,
}

struct Replay<'a> {
    objects: &'a mut Objects,
    /// Affected commits, parents first.
    order: Vec<Oid>,
    /// Affected commits and their parents.
    commits: HashMap<Oid, Headed>,
    /// Between a parent and its child.
    diffs: HashMap<(Oid, Oid), Changes>,
    places: HashMap<Oid, Place>,
    nodes: Vec<Node>,
    committer: Option<&'a Ident>,
    rewritten: Rewritten,
    /// Nodes that replace each commit.
    replaced: Vec<(Oid, Vec<usize>)>,
}

/// Computes and stores the new commits. `tips` are those of the refs that move.
pub(super) async fn run(
    objects: &mut Objects,
    tips: &[Oid],
    edit: &Edit<'_>,
    emptied: EmptiedCommits,
    committer: Option<&Ident>,
    shallow: &HashSet<Oid>,
) -> Step<Rewritten> {
    let start = edit.start();
    let mut order = objects.descendants(tips, start).await?;
    order.insert(0, start);
    let mut commits = HashMap::new();
    objects
        .read(&order, |oid, data| {
            commits.insert(oid, Headed::parse(data));
            Ok(())
        })
        .await?;
    let mut parents = Vec::new();
    let mut seen = HashSet::with_capacity(order.len());
    for oid in &order {
        let own = commits[oid].parents()?;
        if let Some(parent) = own
            .iter()
            .find(|id| commits.contains_key(*id) && !seen.contains(*id))
        {
            return Err(out_of_order(oid, parent).into());
        }
        parents.extend(own);
        seen.insert(*oid);
    }
    if let Some(oid) = order.iter().find(|oid| shallow.contains(oid)) {
        return Err(Stop::Refused(RewriteRefusal::ShallowBoundary {
            commit: oid.to_string(),
        }));
    }
    parents.retain(|oid| !commits.contains_key(oid));
    parents.sort_unstable();
    parents.dedup();
    objects
        .read(&parents, |oid, data| {
            commits.insert(oid, Headed::parse(data));
            Ok(())
        })
        .await?;
    for oid in edit.targets() {
        let commit = commits
            .get(&oid)
            .filter(|_| order.contains(&oid))
            .ok_or_else(|| {
                Stop::Refused(RewriteRefusal::NotInScope {
                    commit: oid.to_string(),
                })
            })?;
        if commit.parents()?.len() > 1 {
            return Err(Stop::Refused(RewriteRefusal::MergeCommit {
                commit: oid.to_string(),
            }));
        }
    }

    // New names and messages are in UTF-8, so the rest of the commit must be too.
    let is_ascii = committer.is_none_or(|committer| committer.to_bytes().is_ascii());
    let legacy: Vec<Oid> = order
        .iter()
        .filter(|oid| commits[*oid].legacy_encoding().is_some())
        .filter(|oid| !is_ascii || (**oid == start && edit.writes_text()))
        .copied()
        .collect();
    for (oid, commit) in to_utf8(objects, &legacy, &commits).await? {
        let commit = commit.ok_or_else(|| {
            GitError::new(
                GitErrorKind::Unsupported,
                format!("commit {oid} cannot be converted from its encoding to UTF-8"),
            )
        })?;
        commits.insert(oid, commit);
    }

    Replay {
        objects,
        order,
        commits,
        diffs: HashMap::new(),
        places: HashMap::new(),
        nodes: Vec::new(),
        committer,
        rewritten: Rewritten::default(),
        replaced: Vec::new(),
    }
    .run(edit, emptied)
    .await
}

impl Replay<'_> {
    async fn run(mut self, edit: &Edit<'_>, emptied: EmptiedCommits) -> Step<Rewritten> {
        let start = edit.start();
        // Trees decided by the edit rather than by replaying.
        let mut fixed: HashMap<Oid, Oid> = HashMap::new();
        match edit {
            Edit::Metadata(oid, changes) => {
                let old = &self.commits[oid];
                let new = with_metadata(old, changes)?;
                if new == *old {
                    return Err(Stop::Refused(RewriteRefusal::NothingChanges));
                }
                self.commits.insert(*oid, new);
                fixed.insert(*oid, self.tree(oid)?);
            }
            Edit::Drop(_) => {}
            Edit::Split(oid, parts, rest) => self.split(*oid, parts, *rest).await?,
            Edit::Move {
                from,
                to,
                changes,
                backwards,
            } => {
                let without = self.without(*from, changes).await?;
                if *backwards {
                    let (to_tree, from_tree) = (self.tree(to)?, self.tree(from)?);
                    let with = self.merge(*to, without, to_tree, from_tree).await?;
                    fixed.extend([(*to, with), (*from, from_tree)]);
                } else {
                    fixed.extend([(*from, without), (*to, self.tree(to)?)]);
                }
            }
        }

        for position in 0..self.order.len() {
            let oid = self.order[position];
            if self.places.contains_key(&oid) {
                continue;
            }
            self.objects.git.check_cancelled()?;
            let tree = self.tree(&oid)?;
            let old_parents = self.commits[&oid].parents()?;
            let mut parents: Vec<Parent> = Vec::new();
            for parent in &old_parents {
                for new in self.place(parent).parents {
                    if !parents.contains(&new) {
                        parents.push(new);
                    }
                }
            }
            if matches!(edit, Edit::Drop(_)) && oid == start {
                let target = match old_parents.first() {
                    Some(parent) => self.tree(parent)?,
                    None => self.objects.empty_tree()?,
                };
                self.objects.flush().await?;
                let changes = Arc::new(diff_trees(self.objects, tree, target).await?);
                self.places.insert(oid, Place { parents, changes });
                self.replaced.push((oid, Vec::new()));
                continue;
            }
            let changes = match fixed.get(&oid) {
                Some(new) => Arc::new(diff_trees(self.objects, tree, *new).await?),
                None => self.carry(position, &old_parents).await?,
            };
            if parents.len() < 2 && self.is_emptied(position, &changes, parents.first()).await? {
                self.rewritten.emptied.push(oid);
                if emptied == EmptiedCommits::Drop {
                    self.places.insert(oid, Place { parents, changes });
                    self.replaced.push((oid, Vec::new()));
                    continue;
                }
            }
            self.nodes.push(Node {
                commit: self.commits[&oid].clone(),
                parents,
                tree: (tree, changes.clone()),
            });
            self.replace(oid, vec![self.nodes.len() - 1], changes);
        }
        self.finish(match edit {
            Edit::Metadata(oid, changes) => {
                changes.committer_date.map(|committed| (*oid, committed))
            }
            _ => None,
        })
        .await
    }

    fn replace(&mut self, oid: Oid, nodes: Vec<usize>, changes: Arc<Changes>) {
        let parents = nodes
            .last()
            .map(|node| Parent::New(*node))
            .into_iter()
            .collect();
        self.places.insert(oid, Place { parents, changes });
        self.replaced.push((oid, nodes));
    }

    fn tree(&self, oid: &Oid) -> Result<Oid> {
        self.commits[oid].tree()
    }

    /// Commits that are not affected stand for themselves.
    fn place(&self, oid: &Oid) -> Place {
        self.places.get(oid).cloned().unwrap_or_else(|| Place {
            parents: vec![Parent::Old(*oid)],
            changes: Arc::default(),
        })
    }

    /// Creates all trees and commits, now that everything else is known.
    async fn finish(self, committed: Option<(Oid, CommitDate)>) -> Step<Rewritten> {
        // Consecutive commits usually share the same changes.
        let mut lists: HashMap<usize, usize> = HashMap::new();
        let mut edits = Edits {
            changes: Vec::new(),
        };
        let mut roots = Vec::new();
        for node in &self.nodes {
            let (tree, changes) = &node.tree;
            if changes.is_empty() {
                roots.push(None);
                continue;
            }
            let index = *lists.entry(Arc::as_ptr(changes).addr()).or_insert_with(|| {
                edits.changes.push(changes.clone());
                edits.changes.len() - 1
            });
            roots.push(Some(((index, Arc::from(&b""[..])), Some(*tree))));
        }
        let mut done = trees::Done::new();
        trees::rewrite(
            self.objects,
            &mut edits,
            &mut done,
            roots.iter().flatten().cloned(),
        )
        .await?;

        let committed = committed.map(|(oid, date)| {
            let nodes = self.replaced.iter().find(|(old, _)| *old == oid);
            (nodes.and_then(|(_, nodes)| nodes.last().copied()), date)
        });
        let mut created: Vec<Oid> = Vec::with_capacity(self.nodes.len());
        for (index, (node, root)) in self.nodes.into_iter().zip(roots).enumerate() {
            let Node {
                mut commit,
                parents,
                tree,
            } = node;
            let tree = match root {
                None => tree.0,
                Some(root) => match done.get(&root).copied().flatten() {
                    Some(tree) => tree,
                    None => self.objects.empty_tree()?,
                },
            };
            let parents: Vec<Oid> = parents
                .iter()
                .map(|parent| match parent {
                    Parent::Old(oid) => *oid,
                    Parent::New(node) => created[*node],
                })
                .collect();
            if commit.parents()? != parents {
                // The signed tags that were merged, which designate the old parents.
                commit.remove("mergetag");
                commit.set_parents(&parents);
            }
            commit.set("tree", tree.to_string().as_bytes());
            commit.unsign();
            let mut committer = self.committer.cloned();
            if let Some((Some(target), date)) = &committed
                && *target == index
            {
                committer = committer.or_else(|| Ident::parse(commit.get("committer")?));
                if let Some(committer) = &mut committer {
                    committer.set_date(&date.to_bytes());
                }
            }
            if let Some(committer) = committer {
                commit.set("committer", &committer.to_bytes());
            }
            created.push(self.objects.add(Kind::Commit, commit.to_bytes())?);
            self.objects.flush_if_large().await?;
        }
        self.objects.flush().await?;

        let mut rewritten = self.rewritten;
        for (oid, place) in &self.places {
            let target = place.parents.first().map(|parent| match parent {
                Parent::Old(oid) => *oid,
                Parent::New(node) => created[*node],
            });
            rewritten.moved.insert(*oid, target);
        }
        rewritten.commits = self
            .replaced
            .into_iter()
            .map(|(oid, nodes)| (oid, nodes.into_iter().map(|node| created[node]).collect()))
            .collect();
        let position: HashMap<Oid, usize> = self
            .order
            .iter()
            .enumerate()
            .map(|(position, oid)| (*oid, position))
            .collect();
        rewritten.commits.sort_by_key(|(oid, _)| position[oid]);
        rewritten.signed = self
            .order
            .iter()
            .filter(|oid| self.commits[*oid].is_signed())
            .count() as u32;
        Ok(rewritten)
    }

    /// Applies what changed in the parents of a commit to this commit.
    async fn carry(&mut self, position: usize, parents: &[Oid]) -> Step<Arc<Changes>> {
        let oid = self.order[position];
        let mut result: Arc<Changes> = Arc::default();
        for parent in parents {
            let moved = self.place(parent).changes;
            if moved.is_empty() {
                continue;
            }
            self.load_diffs(position).await?;
            let own = &self.diffs[&(*parent, oid)];
            if result.is_empty() && !touches(&moved, own) {
                result = moved;
                continue;
            }
            if let Some(carried) = carry_over(&result, &moved, own) {
                result = Arc::new(carried);
                continue;
            }
            let (base, tree) = (self.tree(parent)?, self.tree(&oid)?);
            let ours = self.apply(base, moved).await?;
            let theirs = self.apply(tree, result).await?;
            let merged = self.merge(oid, base, ours, theirs).await?;
            result = Arc::new(diff_trees(self.objects, tree, merged).await?);
        }
        Ok(result)
    }

    /// Whether a commit that changed something, or merged, has now the same tree as `remaining`, its
    /// only parent.
    async fn is_emptied(
        &mut self,
        position: usize,
        changes: &Changes,
        remaining: Option<&Parent>,
    ) -> Result<bool> {
        let oid = self.order[position];
        let parents = self.commits[&oid].parents()?;
        // Not the first of a merge if that one is gone.
        let found = parents
            .iter()
            .find(|parent| self.place(parent).parents.first() == remaining)
            .copied();
        let Some(parent) = &found else {
            // Only the oldest commit can be a root.
            let empty = self.objects.empty_tree()?;
            let tree = self.tree(&oid)?;
            if tree == empty || changes.is_empty() {
                return Ok(false);
            }
            let tree = self.apply(tree, Arc::new(changes.clone())).await?;
            return Ok(tree == empty);
        };
        let moved = self.place(parent).changes;
        if moved.is_empty() && changes.is_empty() && parents.len() == 1 {
            return Ok(false);
        }
        self.load_diffs(position).await?;
        let own = &self.diffs[&(*parent, oid)];
        if own.is_empty() && parents.len() == 1 {
            return Ok(false);
        }
        let mut paths = own.keys().chain(moved.keys()).chain(changes.keys());
        Ok(paths.all(|path| {
            let own = own.get(path);
            let moved = moved.get(path);
            let changed = changes.get(path);
            let old_parent = own
                .map(|own| own.0)
                .or(moved.map(|moved| moved.0))
                .or(changed.map(|changed| changed.0))
                .flatten();
            let new_parent = moved.map_or(old_parent, |moved| moved.1);
            let old = own.map_or(old_parent, |own| own.1);
            let new = changed.map_or(old, |changed| changed.1);
            new == new_parent
        }))
    }

    /// Reads what a commit and the next ones change, many at once.
    async fn load_diffs(&mut self, position: usize) -> Result<()> {
        const BATCH: usize = 500;
        let pairs_of = |oid: &Oid| -> Result<Vec<(Oid, Oid)>> {
            let parents = self.commits[oid].parents()?;
            Ok(parents.into_iter().map(|parent| (parent, *oid)).collect())
        };
        let needed = pairs_of(&self.order[position])?;
        if needed.iter().all(|pair| self.diffs.contains_key(pair)) {
            return Ok(());
        }
        let mut pairs = Vec::new();
        for oid in self.order[position..].iter().take(BATCH) {
            pairs.extend(pairs_of(oid)?);
        }
        let mut trees = Vec::with_capacity(pairs.len());
        for (parent, oid) in &pairs {
            trees.push((self.tree(parent)?, self.tree(oid)?));
        }
        let changes = diff_many(self.objects, &trees).await?;
        // The previous batch is not needed any more.
        self.diffs = pairs.into_iter().zip(changes).collect();
        self.objects.git.report(Progress {
            phase: "Rewriting commits".to_owned(),
            remote: false,
            percent: Some((position * 100 / self.order.len()) as u8),
            current: Some(position as u64),
            total: Some(self.order.len() as u64),
            throughput: None,
            done: false,
        });
        Ok(())
    }

    /// The tree that results from some changes, visible to git.
    async fn apply(&mut self, tree: Oid, changes: Arc<Changes>) -> Result<Oid> {
        if changes.is_empty() {
            return Ok(tree);
        }
        let mut edits = Edits {
            changes: vec![changes],
        };
        let root = ((0, Arc::from(&b""[..])), Some(tree));
        let mut done = trees::Done::new();
        trees::rewrite(self.objects, &mut edits, &mut done, [root.clone()]).await?;
        let result = match done.get(&root).copied().flatten() {
            Some(tree) => tree,
            None => self.objects.empty_tree()?,
        };
        self.objects.flush().await?;
        Ok(result)
    }

    /// Merges two trees made from the same one. `commit` is the one to blame for a conflict.
    async fn merge(&mut self, commit: Oid, base: Oid, ours: Oid, theirs: Oid) -> Step<Oid> {
        // Git accepts trees here since 2.45 only. These commits belong to no history.
        let mut commits = Vec::with_capacity(3);
        for tree in [base, ours, theirs] {
            let ident = "JSI Git <> 0 +0000";
            let data = format!("tree {tree}\nauthor {ident}\ncommitter {ident}\n\n");
            commits.push(self.objects.add(Kind::Commit, data.into_bytes())?);
        }
        self.objects.flush().await?;
        let output = self
            .objects
            .git
            // It stores the result.
            .write("merge-tree")
            .config("merge.renames", "true")
            // Would move files, or refuse, depending on guesses about directories.
            .config("merge.directoryRenames", "false")
            .args(["--write-tree", "-z", "--name-only", "--no-messages"])
            .arg(format!("--merge-base={}", commits[0]))
            .revs([commits[1].to_string(), commits[2].to_string()])
            .ok_codes(&[0, 1]) // 1: conflicts
            .run()
            .await?;
        let mut fields = output.nul_fields();
        let tree = Oid::parse(fields.next().unwrap_or_default())?;
        if output.success() {
            return Ok(tree);
        }
        let paths: BTreeSet<RepoPath> = fields
            .filter(|path| !path.is_empty())
            .map(RepoPath::from_git)
            .collect();
        Err(Stop::Refused(RewriteRefusal::Conflict {
            commit: commit.to_string(),
            paths: paths.into_iter().collect(),
        }))
    }

    async fn split(&mut self, oid: Oid, parts: &[CommitPart], rest: Option<&str>) -> Step<()> {
        let commit = self.commits[&oid].clone();
        let tree = commit.tree()?;
        let (mut parents, base) = match commit.parents()?.first() {
            Some(parent) => (vec![Parent::Old(*parent)], self.tree(parent)?),
            None => (Vec::new(), self.objects.empty_tree()?),
        };
        self.objects.flush().await?;
        let files = changed_files(&self.objects.git, oid).await?;

        let mut selection = Selected::default();
        let mut previous = base;
        let mut nodes = Vec::new();
        let mut add = |commit: Headed, parents: &mut Vec<Parent>, tree: Oid| {
            self.nodes.push(Node {
                commit,
                parents: std::mem::take(parents),
                tree: (tree, Arc::default()),
            });
            nodes.push(self.nodes.len() - 1);
            parents.push(Parent::New(self.nodes.len() - 1));
        };
        for (index, part) in parts.iter().enumerate() {
            selection.add(&part.changes);
            let part_tree = selection
                .apply(&self.objects.git, oid, &files, base, false)
                .await?;
            if part_tree == previous {
                return Err(GitError::invalid(format!(
                    "part {} of the commit contains nothing of its own",
                    index + 1
                ))
                .into());
            }
            add(
                with_message(&commit, &part.message)?,
                &mut parents,
                part_tree,
            );
            previous = part_tree;
        }
        if previous != tree {
            let last = match rest {
                Some(message) => with_message(&commit, message)?,
                None => commit,
            };
            add(last, &mut parents, tree);
        }
        if nodes.len() < 2 {
            return Err(
                GitError::invalid("the commit must be split into at least two parts").into(),
            );
        }
        self.replace(oid, nodes, Arc::default());
        Ok(())
    }

    /// The tree of a commit without some of its changes.
    async fn without(&mut self, oid: Oid, changes: &[CommitChange]) -> Step<Oid> {
        let tree = self.tree(&oid)?;
        let mut selection = Selected::default();
        selection.add(changes);
        let files = changed_files(&self.objects.git, oid).await?;
        let without = selection
            .apply(&self.objects.git, oid, &files, tree, true)
            .await?;
        if without == tree {
            return Err(GitError::invalid("no change is selected").into());
        }
        Ok(without)
    }
}

/// Whether a commit changes some of the paths that are different under it now, or paths that
/// cannot exist along with them.
fn touches(moved: &Changes, own: &Changes) -> bool {
    moved
        .keys()
        .any(|path| own.contains_key(path) || clashes(path, own, |_| true))
}

/// Whether `path` is inside of a file of `changes`, or a directory containing one, among the files
/// that exist after the changes and for which `exists` agrees.
fn clashes(path: &[u8], changes: &Changes, exists: impl Fn(&[u8]) -> bool) -> bool {
    let is_file =
        |path: &[u8]| changes.get(path).is_some_and(|(_, new)| new.is_some()) && exists(path);
    let parents = path
        .iter()
        .enumerate()
        .filter(|(_, byte)| **byte == b'/')
        .map(|(slash, _)| &path[..slash]);
    if parents.into_iter().any(is_file) {
        return true;
    }
    let directory = [path, b"/"].concat();
    changes
        .range(directory.clone()..)
        .take_while(|(path, _)| path.starts_with(&directory))
        .any(|(path, (_, new))| new.is_some() && exists(path))
}

/// Adds changes made in a parent to those of a commit, if no file changes on both sides.
///
/// `result` goes from the old commit to the new one, `moved` from the old parent to the new one,
/// and `own` from the old parent to the old commit.
fn carry_over(result: &Changes, moved: &Changes, own: &Changes) -> Option<Changes> {
    let mut carried = result.clone();
    for (path, (old, new)) in moved {
        let original = own.get(path).map_or(*old, |own| own.1);
        let current = carried.get(path).map_or(original, |change| change.1);
        if current == *new {
            continue;
        }
        if current != *old {
            return None;
        }
        if original == *new {
            carried.remove(path);
        } else {
            carried.insert(path.clone(), (original, *new));
        }
    }
    let still_exists = |path: &[u8]| carried.get(path).is_none_or(|(_, new)| new.is_some());
    let is_possible = carried
        .iter()
        .filter(|(_, (_, new))| new.is_some())
        .all(|(path, _)| !clashes(path, own, still_exists) && !clashes(path, &carried, |_| true));
    is_possible.then_some(carried)
}

/// Compares pairs of trees.
async fn diff_many(objects: &Objects, pairs: &[(Oid, Oid)]) -> Result<Vec<Changes>> {
    let input: Vec<u8> = pairs
        .iter()
        .flat_map(|(old, new)| format!("{old} {new}\n").into_bytes())
        .collect();
    let output = objects
        .git
        .read("diff-tree")
        .args([
            "--stdin",
            "--raw",
            "-r",
            "-z",
            "--no-abbrev",
            "--no-renames",
            "--no-relative",
            "--no-ext-diff",
            "--ignore-submodules=none",
        ])
        .stdin(input)
        .run()
        .await?;
    let unexpected = || GitError::parse("the changed files", "a field is missing");
    let file = |mode: &[u8], oid: &[u8]| -> Result<Option<File>> {
        if mode == b"000000" {
            return Ok(None);
        }
        Ok(Some((Mode::parse(mode)?, Oid::parse(oid)?)))
    };
    let mut all: Vec<Changes> = Vec::with_capacity(pairs.len());
    let mut rest = &output.stdout[..];
    while !rest.is_empty() {
        let Some(record) = rest.strip_prefix(b":") else {
            // The two trees, on their own line.
            all.push(Changes::new());
            rest = split_once(rest, b'\n').ok_or_else(unexpected)?.1;
            continue;
        };
        // `:<old mode> <new mode> <old id> <new id> <change>`, then the path.
        let (record, after) = split_once(record, 0).ok_or_else(unexpected)?;
        let (path, after) = split_once(after, 0).ok_or_else(unexpected)?;
        rest = after;
        let words: Vec<&[u8]> = record.split(|byte| *byte == b' ').collect();
        let [old_mode, new_mode, old_oid, new_oid, _] = words[..] else {
            return Err(unexpected());
        };
        all.last_mut().ok_or_else(unexpected)?.insert(
            path.to_vec(),
            (file(old_mode, old_oid)?, file(new_mode, new_oid)?),
        );
    }
    if all.len() != pairs.len() {
        return Err(unexpected());
    }
    Ok(all)
}

pub(super) async fn diff_trees(objects: &Objects, old: Oid, new: Oid) -> Result<Changes> {
    if old == new {
        return Ok(Changes::new());
    }
    Ok(diff_many(objects, &[(old, new)])
        .await?
        .pop()
        .unwrap_or_default())
}

fn target(oid: Oid) -> Result<DiffTarget> {
    Ok(DiffTarget::Commit {
        revision: Revision::new(oid.to_string())?,
        parent: None,
    })
}

/// The files as the UI lists them, renames included.
async fn changed_files(git: &Git, oid: Oid) -> Result<Vec<FileChange>> {
    diff::files(git, &target(oid)?, &DiffOptions::default()).await
}

/// Chosen changes of a commit, by file.
#[derive(Default)]
struct Selected {
    files: BTreeSet<RepoPath>,
    lines: BTreeMap<RepoPath, PartialChange>,
}

impl Selected {
    fn add(&mut self, changes: &[CommitChange]) {
        for change in changes {
            match change {
                CommitChange::File { path } => {
                    self.files.insert(path.clone());
                }
                CommitChange::Lines { change } => {
                    self.lines
                        .entry(change.path.clone())
                        .and_modify(|lines| lines.hunks.extend(change.hunks.iter().cloned()))
                        .or_insert_with(|| change.clone());
                }
            }
        }
    }

    /// Makes the chosen changes of `commit` in `tree`, or undoes them. Returns the new tree.
    async fn apply(
        &self,
        git: &Git,
        commit: Oid,
        files: &[FileChange],
        tree: Oid,
        undo: bool,
    ) -> Result<Oid> {
        let mut whole = self.files.clone();
        let mut patches = Vec::new();
        for (path, change) in &self.lines {
            if whole.contains(path) {
                continue;
            }
            let lines = SelectedLines::read(git, &target(commit)?, change, undo).await?;
            if lines.is_everything {
                whole.insert(path.clone());
            } else if lines.is_rename {
                return Err(GitError::new(
                    GitErrorKind::Unsupported,
                    format!(
                        "cannot select lines of '{}': it was renamed",
                        path.display()
                    ),
                ));
            } else {
                patches.push(lines);
            }
        }

        // `<mode> <id>\t<path>`, where mode 0 removes the file.
        let mut entries = Vec::new();
        let mut set = |path: &RepoPath, mode: Option<&str>, oid: Option<&str>| {
            let removed = "0".repeat(commit.raw().len() * 2);
            let (mode, oid) = (mode.unwrap_or("0"), oid.unwrap_or(&removed));
            entries.extend_from_slice(format!("{mode} {oid}\t").as_bytes());
            entries.extend_from_slice(path.as_bytes());
            entries.push(0);
        };
        for path in &whole {
            let file = files
                .iter()
                .find(|file| file.path == *path)
                .ok_or_else(|| {
                    GitError::new(
                        GitErrorKind::PathNotFound,
                        format!("commit {commit} does not change '{}'", path.display()),
                    )
                })?;
            let (old_mode, old_oid) = (file.old_mode.as_deref(), file.old_oid.as_deref());
            let (new_mode, new_oid) = (file.new_mode.as_deref(), file.new_oid.as_deref());
            let source = file.original_path.as_ref();
            let is_rename = file.change == ChangeKind::Renamed;
            match (undo, source) {
                (false, source) => {
                    if let Some(source) = source.filter(|_| is_rename) {
                        set(source, None, None);
                    }
                    set(path, new_mode, new_oid);
                }
                (true, None) => set(path, old_mode, old_oid),
                (true, Some(source)) => {
                    set(path, None, None);
                    if is_rename {
                        set(source, old_mode, old_oid);
                    }
                }
            }
        }

        // An index of its own: that of the user does not change.
        let directory = tempfile::tempdir()?;
        let git = git.with_env("GIT_INDEX_FILE", directory.path().join("index"));
        git.write("read-tree").rev(tree.to_string()).run().await?;
        if !entries.is_empty() {
            git.write("update-index")
                .args(["-z", "--index-info"])
                .stdin(entries)
                .run()
                .await?;
        }
        for patch in patches {
            patch.apply(&git, true).await?;
        }
        let output = git.write("write-tree").run().await?;
        Oid::parse(output.stdout.trim_ascii_end())
    }
}

/// Converts commits written in another encoding. `None` for those that cannot be converted, such as
/// those whose message contains NUL: git stops there.
pub(super) async fn to_utf8(
    objects: &Objects,
    oids: &[Oid],
    commits: &HashMap<Oid, Headed>,
) -> Result<Vec<(Oid, Option<Headed>)>> {
    if oids.is_empty() {
        return Ok(Vec::new());
    }
    let output = objects
        .git
        .read("log")
        .args([
            "--no-walk=unsorted",
            "--stdin",
            "--encoding=UTF-8",
            "--format=%H%x00%an%x00%ae%x00%cn%x00%ce%x00%B%x00",
        ])
        .stdin(super::objects::lines(oids))
        .run()
        .await?;
    let fields: Vec<&[u8]> = output.nul_fields().collect();
    let mut converted = Vec::with_capacity(oids.len());
    for record in fields.as_chunks::<6>().0 {
        let oid = Oid::parse(record[0].trim_ascii_start())?;
        let mut commit = commits[&oid].clone();
        let has_nul = |body: &Vec<u8>| body.contains(&0);
        let mut is_complete = !commit.body.as_ref().is_some_and(has_nul);
        for (header, name, email) in [
            ("author", record[1], record[2]),
            ("committer", record[3], record[4]),
        ] {
            let Some(mut ident) = commit.get(header).and_then(Ident::parse) else {
                continue;
            };
            if ident.email.contains(&b'<') {
                // Damaged: git only sees a part of it.
                is_complete &= ident.to_bytes().is_ascii();
                continue;
            }
            ident.set_name(name);
            ident.email = email.to_vec();
            commit.set(header, &ident.to_bytes());
        }
        commit.body = commit.body.is_some().then(|| record[5].to_vec());
        commit.remove("encoding");
        let is_utf8 = record[1..]
            .iter()
            .all(|field| std::str::from_utf8(field).is_ok());
        converted.push((oid, (is_complete && is_utf8).then_some(commit)));
    }
    if converted.len() != oids.len() {
        return Err(GitError::parse("the commits", "some are missing"));
    }
    Ok(converted)
}

impl CommitDate {
    fn to_bytes(self) -> Vec<u8> {
        let offset = self.utc_offset.unsigned_abs();
        let sign = if self.utc_offset < 0 { '-' } else { '+' };
        format!("{} {sign}{:02}{:02}", self.time, offset / 60, offset % 60).into_bytes()
    }

    fn check(self) -> Result<()> {
        if self.time < 0 || self.utc_offset.abs() > 14 * 60 {
            return Err(GitError::invalid("git cannot store this date"));
        }
        Ok(())
    }
}

/// Checks a name or an email, which cannot contain the characters that delimit them.
pub(super) fn check_ident(what: &str, value: &str) -> Result<()> {
    if value.contains(['<', '>', '\n', '\0']) {
        return Err(GitError::invalid(format!(
            "invalid {what} '{}'",
            value.escape_debug()
        )));
    }
    Ok(())
}

fn with_metadata(commit: &Headed, changes: &CommitMetadata) -> Result<Headed> {
    let mut new = match &changes.message {
        Some(message) => with_message(commit, message)?,
        None => commit.clone(),
    };
    for date in [changes.author_date, changes.committer_date]
        .into_iter()
        .flatten()
    {
        date.check()?;
    }
    if changes.author.is_some() || changes.author_date.is_some() {
        let mut author = commit
            .get("author")
            .and_then(Ident::parse)
            .ok_or_else(|| GitError::parse("a commit", "the author is damaged"))?;
        if let Some(Identity { name, email }) = &changes.author {
            check_ident("name", name)?;
            check_ident("email", email)?;
            if name.trim().is_empty() {
                return Err(GitError::invalid("the name of the author is empty"));
            }
            author.set_name(name.trim().as_bytes());
            author.email = email.trim().as_bytes().to_vec();
        }
        if let Some(date) = changes.author_date {
            author.set_date(&date.to_bytes());
        }
        new.set("author", &author.to_bytes());
    }
    if let Some(date) = changes.committer_date
        && let Some(mut committer) = commit.get("committer").and_then(Ident::parse)
    {
        committer.set_date(&date.to_bytes());
        new.set("committer", &committer.to_bytes());
    }
    Ok(new)
}

fn with_message(commit: &Headed, message: &str) -> Result<Headed> {
    crate::validate::no_nul("the message", message)?;
    let message = clean_message(message);
    if message.is_empty() {
        return Err(GitError::invalid("the message is empty"));
    }
    let mut new = commit.clone();
    let is_same = commit
        .body
        .as_ref()
        .and_then(|body| std::str::from_utf8(body).ok())
        .is_some_and(|body| clean_message(body) == message);
    if !is_same {
        new.body = Some(message.into_bytes());
    }
    Ok(new)
}

/// Does what `git commit --cleanup=whitespace` does.
fn clean_message(message: &str) -> String {
    let mut out = String::with_capacity(message.len() + 1);
    let mut blank = false;
    for line in message.lines().map(str::trim_ascii_end) {
        if line.is_empty() {
            blank = !out.is_empty();
            continue;
        }
        if std::mem::take(&mut blank) {
            out.push('\n');
        }
        out.push_str(line);
        out.push('\n');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(id: u8) -> Option<File> {
        (id > 0).then(|| {
            (
                Mode::parse(b"100644").unwrap(),
                Oid::from_raw(&[id; 20]).unwrap(),
            )
        })
    }

    fn changes(list: &[(&str, u8, u8)]) -> Changes {
        list.iter()
            .map(|(path, old, new)| (path.as_bytes().to_vec(), (file(*old), file(*new))))
            .collect()
    }

    #[test]
    fn messages_are_cleaned_like_git() {
        assert_eq!(clean_message("\n\na  \r\n\n\n\nb\n\n"), "a\n\nb\n");
        assert_eq!(clean_message(" \n\t\n"), "");
    }

    #[test]
    fn changes_are_carried_over_when_paths_differ() {
        let none = Changes::new();
        let carry = |moved: &[(&str, u8, u8)], own: &[(&str, u8, u8)]| {
            carry_over(&none, &changes(moved), &changes(own))
        };
        // Untouched, already done, and undone by the commit.
        let moved = [("a", 1, 2)];
        assert_eq!(carry(&moved, &[("b", 1, 2)]), Some(changes(&moved)));
        assert_eq!(carry(&moved, &[("a", 1, 2)]), Some(changes(&[])));
        assert_eq!(carry(&moved, &[("a", 1, 3)]), None);
        assert_eq!(carry(&moved, &[("a", 1, 0)]), None);
        // A file and a directory cannot have the same name.
        assert_eq!(carry(&[("x/y", 0, 1)], &[("x", 0, 1)]), None);
        assert_eq!(carry(&[("x", 0, 1)], &[("x/y", 0, 1)]), None);
        assert!(carry(&[("x/y", 0, 1)], &[("x", 1, 0)]).is_some());
    }

    #[test]
    fn a_merge_receives_the_same_change_from_both_parents_once() {
        let moved = changes(&[("a", 1, 2)]);
        let first = carry_over(&Changes::new(), &moved, &changes(&[])).unwrap();
        assert_eq!(carry_over(&first, &moved, &changes(&[])), Some(first));
    }
}
