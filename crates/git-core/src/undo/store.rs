//! Restore points as commits: writing, reading, listing and deleting them.

use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs,
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize, de::DeserializeOwned};

use super::{
    MAX_AGE, MAX_ENTRIES, UndoEntry, UndoId,
    capture::{self, Captured, IndexEntries, Place, State},
    effects::Effects,
};
use crate::{
    error::{GitError, GitErrorKind, Result},
    runner::Git,
};

const FORMAT: u32 = 1;
const ENTRIES: &str = "refs/jsi-git/undo/";
const KEPT: &str = "refs/jsi-git/keep/";

/// `entry.json`
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EntryFile {
    format: u32,
    worktree: String,
    entry: UndoEntry,
}

/// A restore point, read back.
pub struct Saved {
    pub entry: UndoEntry,
    pub state: State,
    /// `None` if the end of the operation was not recorded.
    pub effects: Option<Effects>,
}

impl Saved {
    /// The content of the index before the operation.
    pub async fn index_entries(&self, place: &Place) -> Result<IndexEntries> {
        let Some(oid) = &self.state.index else {
            return Ok(IndexEntries::new());
        };
        let temporary = place.temporary()?;
        let file = temporary.join("index");
        fs::write(&file, read_blob(&place.internal, oid).await?)?;
        capture::read_index(&place.internal, &file, &self.state.intent_to_add).await
    }
}

fn entry_ref(id: &UndoId) -> String {
    format!("{ENTRIES}{}", id.as_str())
}

/// A new id, and the time it contains.
pub fn new_id() -> (UndoId, u64) {
    static LAST: AtomicU64 = AtomicU64::new(0);
    let now = millis(SystemTime::now());
    // Later than the previous one, even within the same millisecond.
    let previous = LAST.fetch_max(now, Ordering::Relaxed);
    let time = if previous >= now {
        LAST.fetch_add(1, Ordering::Relaxed) + 1
    } else {
        now
    };
    // Another process could create one at the same time.
    (
        UndoId(format!("{time:012x}-{:x}", std::process::id())),
        time,
    )
}

fn millis(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .map_or(0, |age| u64::try_from(age.as_millis()).unwrap_or(u64::MAX))
}

/// The time in an id.
fn time_of(id: &UndoId) -> Option<u64> {
    u64::from_str_radix(id.as_str().split('-').next()?, 16).ok()
}

/// Creates a restore point.
pub async fn save(
    place: &Place,
    entry: &UndoEntry,
    captured: &Captured,
    effects: Option<&Effects>,
) -> Result<()> {
    let git = &place.internal;
    let mut objects = captured.blobs.clone();
    let mut parents = BTreeSet::new();
    let mut kept = Vec::new();
    for (oid, kind) in object_types(git, &captured.mentioned).await? {
        match kind.as_str() {
            "commit" => {
                parents.insert(oid);
            }
            "blob" => {
                objects.insert(oid);
            }
            // Tags, which only a ref can keep, and the rare trees.
            _ => kept.push(oid),
        }
    }

    let objects = objects
        .iter()
        .map(|oid| Item::blob(oid, oid.clone()))
        .collect();
    let mut root = vec![
        Item::tree("objects", make_tree(git, objects).await?),
        Item::blob(
            "entry.json",
            write_json(git, &entry_file(place, entry)).await?,
        ),
        Item::blob("state.json", write_json(git, &captured.state).await?),
    ];
    if let Some(effects) = effects {
        root.push(Item::blob("effects.json", write_json(git, effects).await?));
    }
    if let Some(index) = &captured.state.index {
        root.push(Item::blob("index", index.clone()));
    }
    if let Some(tree) = &captured.index_tree {
        root.push(Item::tree("index-tree", tree.clone()));
    }
    let tree = make_tree(git, root).await?;
    let commit = write_commit(git, entry, &tree, parents.iter().map(String::as_str)).await?;

    let mut updates = Vec::new();
    for (number, oid) in kept.iter().enumerate() {
        let name = format!("{KEPT}{}/{number}", entry.id.as_str());
        create_ref(&mut updates, &name, oid);
    }
    create_ref(&mut updates, &entry_ref(&entry.id), &commit);
    update_refs(git, updates).await
}

/// Adds the effects of the operation to a restore point.
pub async fn update(place: &Place, saved: &Saved, effects: &Effects) -> Result<()> {
    let git = &place.internal;
    let name = entry_ref(&saved.entry.id);
    let commit = read_blobs(git, std::slice::from_ref(&name))
        .await?
        .pop()
        .flatten();
    let commit = String::from_utf8(commit.unwrap_or_default())
        .map_err(|_| GitError::parse("a restore point", "not text"))?;
    let headers = commit.lines().take_while(|line| !line.is_empty());
    let parents: Vec<&str> = headers
        .filter_map(|line| line.strip_prefix("parent "))
        .collect();

    let mut root = Vec::new();
    let listing = git.read("ls-tree").arg("-z").rev(&name).run().await?;
    for line in listing.nul_fields() {
        let line = String::from_utf8_lossy(line);
        let item = line.split_once('\t').and_then(|(data, name)| {
            let oid = data.rsplit(' ').next()?;
            Some(Item {
                name: name.to_owned(),
                oid: oid.to_owned(),
                is_tree: data.contains(" tree "),
            })
        });
        root.push(item.ok_or_else(|| GitError::parse("a restore point", &line))?);
    }
    root.retain(|item| item.name != "entry.json" && item.name != "effects.json");
    let entry = entry_file(place, &saved.entry);
    root.push(Item::blob("entry.json", write_json(git, &entry).await?));
    root.push(Item::blob("effects.json", write_json(git, effects).await?));

    let tree = make_tree(git, root).await?;
    let commit = write_commit(git, &saved.entry, &tree, parents.into_iter()).await?;
    update_refs(git, format!("update {name}\0{commit}\0\0").into_bytes()).await
}

pub async fn load(place: &Place, id: &UndoId) -> Result<Saved> {
    let name = entry_ref(id);
    let files = ["entry.json", "state.json", "effects.json"].map(|file| format!("{name}:{file}"));
    let contents = read_blobs(&place.internal, &files).await?;
    let [Some(entry), Some(state), effects] = &contents[..] else {
        return Err(GitError::new(
            GitErrorKind::RevisionNotFound,
            "this restore point does not exist any more",
        ));
    };
    let entry: EntryFile = parse_json(entry)?;
    if entry.format != FORMAT {
        return Err(GitError::new(
            GitErrorKind::Unsupported,
            "this restore point was created by another version of the app",
        ));
    }
    if entry.worktree != place.worktree_name {
        return Err(GitError::invalid(
            "this restore point belongs to another worktree of the repository",
        ));
    }
    Ok(Saved {
        entry: entry.entry,
        state: parse_json(state)?,
        effects: effects.as_deref().map(parse_json).transpose()?,
    })
}

/// The restore points of this worktree, oldest first.
pub async fn list(place: &Place) -> Result<Vec<UndoEntry>> {
    let entries = list_all(place).await?.into_iter().filter_map(|(id, file)| {
        let file = file?;
        (file.worktree == place.worktree_name && file.entry.id == id).then_some(file.entry)
    });
    Ok(entries.collect())
}

/// Those of all worktrees, oldest first. Without the content of those this version cannot read.
async fn list_all(place: &Place) -> Result<Vec<(UndoId, Option<EntryFile>)>> {
    let git = &place.internal;
    let output = git
        .read("for-each-ref")
        .arg("--format=%(refname)")
        .rev(ENTRIES)
        .run()
        .await?
        .text();
    let names: Vec<&str> = output.lines().collect();
    let files: Vec<String> = names
        .iter()
        .map(|name| format!("{name}:entry.json"))
        .collect();
    let contents = read_blobs(git, &files).await?;
    let mut entries = Vec::new();
    for (name, content) in names.into_iter().zip(contents) {
        let Ok(id) = UndoId::try_from(name[ENTRIES.len()..].to_owned()) else {
            continue;
        };
        let file = content
            .and_then(|content| parse_json::<EntryFile>(&content).ok())
            .filter(|file| file.format == FORMAT);
        entries.push((id, file));
    }
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(entries)
}

/// Deletes the restore points that are too old or too many. Returns how many.
pub async fn prune(git: &Git) -> Result<usize> {
    let place = Place::find(git).await?;
    prune_at(&place, millis(SystemTime::now())).await
}

pub async fn prune_at(place: &Place, now: u64) -> Result<usize> {
    let oldest = now.saturating_sub(u64::try_from(MAX_AGE.as_millis()).unwrap_or(u64::MAX));
    let mut counts: HashMap<Option<String>, usize> = HashMap::new();
    let mut expired = Vec::new();
    for (id, file) in list_all(place).await?.into_iter().rev() {
        let count = counts.entry(file.map(|file| file.worktree)).or_default();
        *count += 1;
        if *count > MAX_ENTRIES || time_of(&id).is_some_and(|time| time < oldest) {
            expired.push(id);
        }
    }
    for id in &expired {
        delete(place, id).await?;
    }
    let yesterday = SystemTime::now() - Duration::from_secs(24 * 3600);
    capture::remove_old_temporaries(&place.git_dir, yesterday);
    Ok(expired.len())
}

pub async fn delete(place: &Place, id: &UndoId) -> Result<()> {
    let git = &place.internal;
    let kept = git
        .read("for-each-ref")
        .arg("--format=%(refname)")
        .rev(format!("{KEPT}{}/", id.as_str()))
        .run()
        .await?
        .text();
    let mut updates = Vec::new();
    for name in kept.lines().chain([entry_ref(id).as_str()]) {
        updates.extend_from_slice(format!("delete {name}\0\0").as_bytes());
    }
    update_refs(git, updates).await
}

fn entry_file(place: &Place, entry: &UndoEntry) -> EntryFile {
    EntryFile {
        format: FORMAT,
        worktree: place.worktree_name.clone(),
        entry: entry.clone(),
    }
}

pub fn create_ref(updates: &mut Vec<u8>, name: &str, oid: &str) {
    updates.extend_from_slice(format!("create {name}\0{oid}\0").as_bytes());
}

/// Applies instructions for `update-ref -z --stdin`, all or none.
pub async fn update_refs(git: &Git, updates: Vec<u8>) -> Result<()> {
    git.write("update-ref")
        .args(["-m", "jsi-git: undo", "--stdin", "-z"])
        .stdin(updates)
        .run()
        .await?;
    Ok(())
}

struct Item {
    name: String,
    oid: String,
    is_tree: bool,
}

impl Item {
    fn blob(name: &str, oid: String) -> Self {
        Self {
            name: name.to_owned(),
            oid,
            is_tree: false,
        }
    }

    fn tree(name: &str, oid: String) -> Self {
        Self {
            is_tree: true,
            ..Self::blob(name, oid)
        }
    }
}

async fn make_tree(git: &Git, items: Vec<Item>) -> Result<String> {
    let mut input = Vec::new();
    for Item { name, oid, is_tree } in items {
        let kind = if is_tree {
            "040000 tree"
        } else {
            "100644 blob"
        };
        input.extend_from_slice(format!("{kind} {oid}\t{name}\0").as_bytes());
    }
    let output = git.write("mktree").arg("-z").stdin(input).run().await?;
    Ok(output.text())
}

async fn write_commit(
    git: &Git,
    entry: &UndoEntry,
    tree: &str,
    parents: impl Iterator<Item = &str>,
) -> Result<String> {
    // Not `commit-tree`, which needs an identity, and takes parents on a command line of limited
    // length.
    let person = format!(
        "JSI Git <jsi-git@localhost> {} +0000",
        entry.created_at / 1000
    );
    let parents: String = parents.map(|oid| format!("parent {oid}\n")).collect();
    let content = format!(
        "tree {tree}\n{parents}author {person}\ncommitter {person}\n\n\
         JSI Git restore point before: {}\n",
        entry.operation.escape_debug()
    );
    let output = git
        .write("hash-object")
        .args(["-t", "commit", "-w", "--stdin"])
        .stdin(content)
        .run()
        .await?;
    Ok(output.text())
}

async fn write_json(git: &Git, value: &impl Serialize) -> Result<String> {
    let json = serde_json::to_vec(value)
        .map_err(|error| GitError::new(GitErrorKind::Io, error.to_string()))?;
    let output = git
        .write("hash-object")
        .args(["-w", "--stdin"])
        .stdin(json)
        .run()
        .await?;
    Ok(output.text())
}

fn parse_json<T: DeserializeOwned>(content: &[u8]) -> Result<T> {
    serde_json::from_slice(content).map_err(|error| GitError::parse("a restore point", error))
}

/// Types of the objects that exist.
async fn object_types(git: &Git, oids: &BTreeSet<String>) -> Result<BTreeMap<String, String>> {
    if oids.is_empty() {
        return Ok(BTreeMap::new());
    }
    let list: String = oids.iter().map(|oid| format!("{oid}\n")).collect();
    let output = git
        .read("cat-file")
        .arg("--batch-check=%(objectname) %(objecttype)")
        // Do not download what a partial clone lacks.
        .env("GIT_NO_LAZY_FETCH", "1")
        .stdin(list)
        .run()
        .await?
        .text();
    let types = output.lines().filter_map(|line| line.split_once(' '));
    Ok(types
        .filter(|(_, kind)| *kind != "missing")
        .map(|(oid, kind)| (oid.to_owned(), kind.to_owned()))
        .collect())
}

pub async fn read_blob(git: &Git, oid: &str) -> Result<Vec<u8>> {
    let content = read_blobs(git, &[oid.to_owned()]).await?.pop().flatten();
    content.ok_or_else(|| {
        GitError::new(
            GitErrorKind::CorruptRepository,
            format!("object {oid} of the restore point is missing"),
        )
    })
}

/// Contents of objects, in the same order. `None` for those that do not exist.
pub async fn read_blobs(git: &Git, names: &[String]) -> Result<Vec<Option<Vec<u8>>>> {
    if names.is_empty() {
        return Ok(Vec::new());
    }
    let list: String = names.iter().map(|name| format!("{name}\n")).collect();
    let output = git
        .read("cat-file")
        .arg("--batch=%(objectsize)")
        .stdin(list)
        .run()
        .await?
        .stdout;
    let unexpected = || GitError::parse("objects", "truncated");
    let mut rest = &output[..];
    let mut contents = Vec::with_capacity(names.len());
    for _ in names {
        let end = rest
            .iter()
            .position(|byte| *byte == b'\n')
            .ok_or_else(unexpected)?;
        let (header, body) = (&rest[..end], &rest[end + 1..]);
        // `<name> missing` otherwise
        let size = std::str::from_utf8(header)
            .ok()
            .and_then(|text| text.parse::<usize>().ok());
        let Some(size) = size else {
            contents.push(None);
            rest = body;
            continue;
        };
        contents.push(Some(body.get(..size).ok_or_else(unexpected)?.to_vec()));
        rest = body.get(size + 1..).ok_or_else(unexpected)?;
    }
    Ok(contents)
}
