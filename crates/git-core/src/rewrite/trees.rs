//! Changing many trees at once, each distinct directory only once.
//!
//! Objects are read level by level, so the number of commands depends on the depth of the
//! directories and not on the number of commits.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    hash::Hash,
    sync::Arc,
};

use super::objects::{
    Entry, Kind, Mode, Objects, Oid, is_sorted, parse_tree, sort_tree, write_tree,
};
use crate::error::Result;

/// What becomes of an entry of a tree. An entry without slot is removed.
pub(super) enum Slot<P> {
    Keep(Entry),
    /// Depends on the content of the file: see [`Visitor::blob`].
    Blob(Entry),
    /// Depends on what the directory contains. Removed if nothing remains in it.
    Tree {
        name: Vec<u8>,
        mode: Mode,
        place: P,
        /// `None` for a new directory.
        oid: Option<Oid>,
    },
}

/// A way of changing trees.
pub(super) trait Visitor {
    /// What the result depends on, besides the content of the directory. Usually where it is.
    type Place: Clone + Eq + Hash + Send + Sync;

    fn visit(&mut self, place: &Self::Place, entries: Vec<Entry>) -> Vec<Slot<Self::Place>>;

    /// Called with files that [`blob`](Self::blob) will be asked about, possibly several times
    /// with the same.
    fn prepare(
        &mut self,
        _objects: &mut Objects,
        _blobs: Vec<Oid>,
    ) -> impl Future<Output = Result<()>> + Send {
        std::future::ready(Ok(()))
    }

    fn blob(&mut self, _place: &Self::Place, entry: Entry) -> Option<Entry> {
        Some(entry)
    }
}

type Key<P> = (P, Option<Oid>);

/// Trees already changed. `None` is an empty tree, which git does not store in another tree.
pub(super) type Done<P> = HashMap<Key<P>, Option<Oid>>;

/// Trees read, and what to put in their place.
struct Loaded<P> {
    slots: HashMap<Key<P>, Vec<Slot<P>>>,
    /// Those whose entries are in an order that git does not write any more. Kept if nothing
    /// changes.
    unusual: HashMap<Oid, Vec<Entry>>,
}

/// Changes the trees `roots`, and records the results in `done`.
pub(super) async fn rewrite<V: Visitor>(
    objects: &mut Objects,
    visitor: &mut V,
    done: &mut Done<V::Place>,
    roots: impl IntoIterator<Item = Key<V::Place>>,
) -> Result<()> {
    let roots: Vec<_> = roots.into_iter().collect();
    let mut loaded = Loaded {
        slots: HashMap::new(),
        unusual: HashMap::new(),
    };
    let mut frontier = roots.clone();
    let mut blobs = Vec::new();
    loop {
        let mut seen = HashSet::new();
        frontier.retain(|key| {
            !done.contains_key(key) && !loaded.slots.contains_key(key) && seen.insert(key.clone())
        });
        if frontier.is_empty() {
            break;
        }
        let mut oids: Vec<Oid> = frontier.iter().filter_map(|(_, oid)| *oid).collect();
        oids.sort_unstable();
        oids.dedup();
        let mut contents = HashMap::with_capacity(oids.len());
        let format = objects.format;
        objects
            .read(&oids, |oid, data| {
                let entries = parse_tree(format, data)?;
                if !is_sorted(&entries) {
                    loaded.unusual.insert(oid, entries.clone());
                }
                contents.insert(oid, entries);
                Ok(())
            })
            .await?;

        let mut next = Vec::new();
        for key in frontier {
            let entries = key.1.and_then(|oid| contents.get(&oid).cloned());
            let slots = visitor.visit(&key.0, entries.unwrap_or_default());
            for slot in &slots {
                match slot {
                    Slot::Keep(_) => {}
                    Slot::Blob(entry) => blobs.push(entry.oid),
                    Slot::Tree { place, oid, .. } => next.push((place.clone(), *oid)),
                }
            }
            loaded.slots.insert(key, slots);
        }
        frontier = next;
    }
    visitor.prepare(objects, blobs).await?;
    for root in roots {
        build(objects, visitor, done, &mut loaded, root)?;
    }
    Ok(())
}

/// Computes a tree whose content is loaded, after those it contains. As deep as the directories.
fn build<V: Visitor>(
    objects: &mut Objects,
    visitor: &mut V,
    done: &mut Done<V::Place>,
    loaded: &mut Loaded<V::Place>,
    key: Key<V::Place>,
) -> Result<Option<Oid>> {
    if let Some(result) = done.get(&key) {
        return Ok(*result);
    }
    let empty = objects.id_of(Kind::Tree, b"")?;
    let mut entries = Vec::new();
    for slot in loaded.slots.remove(&key).unwrap_or_default() {
        match slot {
            Slot::Keep(entry) => entries.push(entry),
            Slot::Blob(entry) => entries.extend(visitor.blob(&key.0, entry)),
            Slot::Tree {
                name,
                mode,
                place,
                oid,
            } => {
                let result = build(objects, visitor, done, loaded, (place, oid))?
                    // Not written by git, but found in the wild. Not ours to clean.
                    .or(oid.filter(|oid| *oid == empty));
                entries.extend(result.map(|oid| Entry { mode, name, oid }));
            }
        }
    }
    let result = if entries.is_empty() {
        None
    } else {
        sort_tree(&mut entries);
        if let Some(oid) = key.1
            && let Some(original) = loaded.unusual.get(&oid)
        {
            let mut sorted = original.clone();
            sort_tree(&mut sorted);
            if sorted == entries {
                done.insert(key, Some(oid));
                return Ok(Some(oid));
            }
        }
        let data = write_tree(&entries);
        let oid = objects.id_of(Kind::Tree, &data)?;
        if key.1 != Some(oid) {
            objects.add(Kind::Tree, data)?;
        }
        Some(oid)
    };
    done.insert(key, result);
    Ok(result)
}

/// A file at some path: its mode and its content.
pub(super) type File = (Mode, Oid);

/// Differences between two trees, by path: what is there before and after.
pub(super) type Changes = BTreeMap<Vec<u8>, (Option<File>, Option<File>)>;

/// Applies [`Changes`] to trees. The place is a list of changes, and a directory ending with `/`.
pub(super) struct Edits {
    pub changes: Vec<Arc<Changes>>,
}

impl Visitor for Edits {
    type Place = (usize, Arc<[u8]>);

    fn visit(&mut self, place: &Self::Place, entries: Vec<Entry>) -> Vec<Slot<Self::Place>> {
        let (index, prefix) = place;
        let mut files: BTreeMap<&[u8], Option<File>> = BTreeMap::new();
        let mut directories: BTreeMap<&[u8], Option<Entry>> = BTreeMap::new();
        for (path, (_, new)) in self.changes[*index]
            .range(prefix.to_vec()..)
            .take_while(|(path, _)| path.starts_with(prefix))
        {
            let rest = &path[prefix.len()..];
            match rest.iter().position(|byte| *byte == b'/') {
                Some(slash) => {
                    directories.insert(&rest[..slash], None);
                }
                None => {
                    files.insert(rest, *new);
                }
            }
        }

        let mut slots = Vec::with_capacity(entries.len());
        for entry in entries {
            if entry.mode.is_tree() {
                match directories.get_mut(&entry.name[..]) {
                    Some(directory) => *directory = Some(entry),
                    None => slots.push(Slot::Keep(entry)),
                }
            } else if !files.contains_key(&entry.name[..]) {
                slots.push(Slot::Keep(entry));
            }
        }
        for (name, file) in files {
            if let Some((mode, oid)) = file {
                slots.push(Slot::Keep(Entry {
                    mode,
                    name: name.to_vec(),
                    oid,
                }));
            }
        }
        for (name, entry) in directories {
            slots.push(Slot::Tree {
                name: name.to_vec(),
                mode: entry.as_ref().map_or(Mode::TREE, |entry| entry.mode),
                place: (*index, [prefix, name, b"/"].concat().into()),
                oid: entry.map(|entry| entry.oid),
            });
        }
        slots
    }
}
