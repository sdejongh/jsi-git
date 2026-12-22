//! What a user can see of a repository, read without the code under test.

use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs,
    path::Path,
    process::Command,
};

use git_core::testkit::TestRepo;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OnDisk {
    File { data: Vec<u8>, is_executable: bool },
    Link(Vec<u8>),
}

/// Paths are quoted like git does, so that they are text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Visible {
    pub refs: BTreeMap<String, String>,
    pub head: String,
    /// `<flags> <mode> <id> <stage>`
    pub index: BTreeMap<String, String>,
    pub files: BTreeMap<String, OnDisk>,
}

pub fn read_refs(repo: &TestRepo) -> BTreeMap<String, String> {
    let list = repo.run(&[
        "for-each-ref",
        "--format=%(refname) %(objectname) %(symref)",
    ]);
    let lines = list
        .lines()
        .filter(|line| !line.starts_with("refs/jsi-git/"));
    lines
        .map(|line| {
            let (name, value) = line.split_once(' ').unwrap();
            (name.to_owned(), value.trim_end().to_owned())
        })
        .collect()
}

impl Visible {
    pub fn read(repo: &TestRepo) -> Self {
        let symbolic = repo.try_run(&["symbolic-ref", "-q", "HEAD"]);
        let head = match symbolic.code {
            0 => symbolic.stdout.trim().to_owned(),
            _ => repo.rev("HEAD"),
        };
        let list = repo.run(&["ls-files", "--stage", "-v"]);
        let entries = list.lines().map(|line| {
            let (data, path) = line.split_once('\t').unwrap();
            (path.to_owned(), data.to_owned())
        });
        let mut files = BTreeMap::new();
        walk(repo.path(), &[], &mut files);
        Self {
            refs: read_refs(repo),
            head,
            index: entries.collect(),
            files,
        }
    }
}

fn walk(directory: &Path, prefix: &[u8], files: &mut BTreeMap<String, OnDisk>) {
    for entry in fs::read_dir(directory).unwrap() {
        let entry = entry.unwrap();
        let name = entry.file_name();
        if name == ".git" {
            continue;
        }
        let path = [prefix, name.as_encoded_bytes()].concat();
        let kind = entry.file_type().unwrap();
        if kind.is_dir() {
            walk(&entry.path(), &[&path[..], b"/"].concat(), files);
            continue;
        }
        let found = if kind.is_symlink() {
            let target = fs::read_link(entry.path()).unwrap();
            OnDisk::Link(target.as_os_str().as_encoded_bytes().to_vec())
        } else {
            OnDisk::File {
                data: fs::read(entry.path()).unwrap(),
                is_executable: is_executable(&entry.path()),
            }
        };
        files.insert(crate::reference::quote(&path), found);
    }
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    fs::metadata(path).unwrap().permissions().mode() & 0o100 != 0
}

#[cfg(not(unix))]
fn is_executable(_: &Path) -> bool {
    false
}

/// The kinds of problems `git fsck` finds, without the objects: a rewritten commit keeps the
/// damaged author of the original.
pub fn problems(repo: &TestRepo) -> Vec<String> {
    let output = repo.try_run(&[
        "fsck",
        "--full",
        "--strict",
        "--no-dangling",
        "--no-progress",
    ]);
    let all = [output.stdout, output.stderr].concat();
    let mut kinds: Vec<String> = all
        .lines()
        .filter(|line| !line.starts_with("notice:") && !line.contains("checking ref database"))
        .map(|line| {
            let words = line.split(' ').filter(|word| {
                let word = word.trim_end_matches(':');
                word.len() < 40 || !word.bytes().all(|byte| byte.is_ascii_hexdigit())
            });
            words.collect::<Vec<_>>().join(" ")
        })
        .collect();
    // Git reports one problem for each commit: this one can appear when another is gone.
    kinds.retain(|kind: &String| !kind.contains("nulInCommit"));
    kinds.sort();
    kinds.dedup();
    kinds
}

/// All objects of a repository, by id.
#[allow(clippy::disallowed_methods)] // Independent from the runner on purpose.
pub fn objects(repo: &TestRepo) -> HashMap<String, (String, Vec<u8>)> {
    let output = Command::new("git")
        .args(["cat-file", "--batch", "--batch-all-objects", "--unordered"])
        .current_dir(repo.path())
        .envs(repo.sandbox().env())
        .output()
        .unwrap();
    assert!(output.status.success());
    let mut objects = HashMap::new();
    let mut rest = &output.stdout[..];
    while !rest.is_empty() {
        let end = rest.iter().position(|byte| *byte == b'\n').unwrap();
        let header = std::str::from_utf8(&rest[..end]).unwrap();
        let words: Vec<&str> = header.split(' ').collect();
        let size: usize = words[2].parse().unwrap();
        let data = rest[end + 1..][..size].to_vec();
        objects.insert(words[0].to_owned(), (words[1].to_owned(), data));
        rest = &rest[end + 2 + size..];
    }
    objects
}

/// Everything some objects lead to, whatever replacements and grafts say.
pub fn reachable(
    objects: &HashMap<String, (String, Vec<u8>)>,
    mut next: Vec<String>,
) -> BTreeSet<String> {
    let mut found = BTreeSet::new();
    while let Some(id) = next.pop() {
        // The commits of submodules are elsewhere.
        let Some((kind, data)) = objects.get(&id) else {
            continue;
        };
        if kind == "tree" {
            let mut rest = &data[..];
            while !rest.is_empty() {
                let end = rest.iter().position(|byte| *byte == 0).unwrap();
                let id_end = end + 1 + id.len() / 2;
                next.push(
                    rest[end + 1..id_end]
                        .iter()
                        .map(|byte| format!("{byte:02x}"))
                        .collect(),
                );
                rest = &rest[id_end..];
            }
        } else if kind != "blob" {
            let text = String::from_utf8_lossy(data);
            let head = text.split("\n\n").next().unwrap();
            let words = head.lines().filter_map(|line| line.split_once(' '));
            let links = words.filter(|(name, _)| ["tree", "parent", "object"].contains(name));
            next.extend(links.map(|(_, id)| id.to_owned()));
        }
        found.insert(id);
        next.retain(|id| !found.contains(id));
    }
    found
}
