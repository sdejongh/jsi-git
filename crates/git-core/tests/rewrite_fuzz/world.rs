//! Random repositories, kept in memory so that the reference can compute on them.
//!
//! Objects are encoded here from the documentation of the formats, without the code under test.

use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs,
    io::Write as _,
    path::Path,
};

use flate2::{Compression, write::ZlibEncoder};
use git_core::testkit::{Sandbox, TestRepo};
use sha1::Digest as _;

use crate::random::Random;

/// Octal mode as in a flat listing, and object id.
pub type File = (&'static str, String);
pub type Files = BTreeMap<Vec<u8>, File>;

pub const SECRET: &str = "hunter2";
pub const LARGE: usize = 3000;

pub struct Store {
    pub sha256: bool,
    pub objects: BTreeMap<String, (&'static str, Vec<u8>)>,
}

impl Store {
    pub fn id(&self, kind: &str, data: &[u8]) -> String {
        let whole = [format!("{kind} {}\0", data.len()).as_bytes(), data].concat();
        let hash = match self.sha256 {
            true => sha2::Sha256::digest(&whole).to_vec(),
            false => sha1::Sha1::digest(&whole).to_vec(),
        };
        hash.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    pub fn add(&mut self, kind: &'static str, data: impl Into<Vec<u8>>) -> String {
        let data = data.into();
        let id = self.id(kind, &data);
        self.objects.insert(id.clone(), (kind, data));
        id
    }

    pub fn data(&self, id: &str) -> &[u8] {
        &self.objects[id].1
    }

    /// The tree containing these files.
    pub fn tree(&mut self, files: &Files) -> String {
        // Names as they are sorted: with a final `/` for directories.
        let mut entries: BTreeMap<Vec<u8>, (&str, String)> = BTreeMap::new();
        let mut directories: BTreeMap<Vec<u8>, Files> = BTreeMap::new();
        for (path, file) in files {
            match path.iter().position(|byte| *byte == b'/') {
                None => {
                    entries.insert(path.clone(), (file.0, file.1.clone()));
                }
                Some(slash) => {
                    directories
                        .entry(path[..=slash].to_vec())
                        .or_default()
                        .insert(path[slash + 1..].to_vec(), file.clone());
                }
            }
        }
        for (name, files) in directories {
            let id = self.tree(&files);
            entries.insert(name, ("40000", id));
        }
        let mut data = Vec::new();
        for (name, (mode, id)) in entries {
            data.extend_from_slice(mode.as_bytes());
            data.push(b' ');
            data.extend_from_slice(name.strip_suffix(b"/").unwrap_or(&name));
            data.push(0);
            let digits = id.as_bytes().chunks(2);
            data.extend(
                digits.map(|pair| {
                    u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap()
                }),
            );
        }
        self.add("tree", data)
    }

    pub fn write_to(&self, git_dir: &Path) {
        for (id, (kind, data)) in &self.objects {
            let directory = git_dir.join("objects").join(&id[..2]);
            fs::create_dir_all(&directory).unwrap();
            let mut encoder = ZlibEncoder::new(Vec::new(), Compression::fast());
            encoder
                .write_all(format!("{kind} {}\0", data.len()).as_bytes())
                .unwrap();
            encoder.write_all(data).unwrap();
            fs::write(directory.join(&id[2..]), encoder.finish().unwrap()).unwrap();
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Commit {
    pub files: Files,
    pub parents: Vec<String>,
    pub author: Vec<u8>,
    pub committer: Vec<u8>,
    /// Headers after the committer, such as `encoding`, in order. Values can have several lines.
    pub headers: Vec<(&'static str, Vec<u8>)>,
    pub body: Vec<u8>,
}

impl Commit {
    pub fn encoding(&self) -> Option<&[u8]> {
        let header = self.headers.iter().find(|(name, _)| *name == "encoding");
        header.map(|(_, value)| &value[..])
    }

    pub fn store(&self, store: &mut Store) -> String {
        let mut data = format!("tree {}\n", store.tree(&self.files)).into_bytes();
        for parent in &self.parents {
            data.extend_from_slice(format!("parent {parent}\n").as_bytes());
        }
        header(&mut data, "author", &self.author);
        header(&mut data, "committer", &self.committer);
        for (name, value) in &self.headers {
            header(&mut data, name, value);
        }
        data.push(b'\n');
        data.extend_from_slice(&self.body);
        store.add("commit", data)
    }
}

fn header(data: &mut Vec<u8>, name: &str, value: &[u8]) {
    data.extend_from_slice(name.as_bytes());
    for (index, line) in value.split(|byte| *byte == b'\n').enumerate() {
        // Continuation lines start with a space.
        data.extend_from_slice(if index == 0 { b" " } else { b"\n " });
        data.extend_from_slice(line);
    }
    data.push(b'\n');
}

#[derive(Clone, Debug)]
pub struct Tag {
    pub object: String,
    pub kind: &'static str,
    pub name: &'static str,
    pub tagger: Option<Vec<u8>>,
    pub text: Vec<u8>,
    pub signature: &'static str,
}

impl Tag {
    pub fn store(&self, store: &mut Store) -> String {
        let mut data = Vec::new();
        header(&mut data, "object", self.object.as_bytes());
        header(&mut data, "type", self.kind.as_bytes());
        header(&mut data, "tag", self.name.as_bytes());
        if let Some(tagger) = &self.tagger {
            header(&mut data, "tagger", tagger);
        }
        data.push(b'\n');
        data.extend_from_slice(&self.text);
        data.extend_from_slice(self.signature.as_bytes());
        store.add("tag", data)
    }
}

const PGP: &str =
    "-----BEGIN PGP SIGNATURE-----\n\niQEzBAABCAAdFiEE\n=abcd\n-----END PGP SIGNATURE-----";
const TAG_SIGNATURES: [&str; 3] = [
    "",
    "-----BEGIN PGP SIGNATURE-----\n\niQEz\n-----END PGP SIGNATURE-----\n",
    "-----BEGIN SSH SIGNATURE-----\nU1NI\n-----END SSH SIGNATURE-----\n",
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Head {
    Branch(&'static str),
    Detached(String),
}

/// What to generate.
#[derive(Clone, Copy, Debug)]
pub struct Profile {
    pub commits: usize,
    /// Only one branch, without merges.
    pub linear: bool,
    /// Objects that `git fast-export` cannot describe, or refuses.
    pub exotic: bool,
}

pub struct World {
    pub store: Store,
    /// By id.
    pub commits: HashMap<String, Commit>,
    /// Parents first.
    pub order: Vec<String>,
    pub tags: HashMap<String, Tag>,
    pub refs: BTreeMap<String, String>,
    pub head: Head,
    pub reftable: bool,
    profile: Profile,
}

pub fn paths() -> Vec<Vec<u8>> {
    let mut paths: Vec<Vec<u8>> = [
        "a.txt",
        "b",
        "dir",
        "dir/a.txt",
        "dir/b",
        "dir/sub/a.txt",
        "dir/sub/deep/c",
        "dir.log",
        "dir-x",
        "dir0",
        "key.log",
        "lib/key.log",
        "lib/x",
        "été/ça",
        "with space",
        "-dash",
        "[x]",
        "Dir2/a",
    ]
    .map(|path| path.as_bytes().to_vec())
    .to_vec();
    if cfg!(unix) {
        paths.extend([
            b"new\nline".to_vec(),
            b"\"quoted\"\t/x\\y".to_vec(),
            b":colon".to_vec(),
            b"star*".to_vec(),
        ]);
    }
    // Some file systems refuse them.
    if cfg!(target_os = "linux") {
        paths.push(b"bytes\xff\xfe/\xe9".to_vec());
    }
    paths
}

const PEOPLE: [&[u8]; 7] = [
    b"Test User <test@example.com>",
    b"Ann <ann@old.example>",
    "Zo\u{e9} Ann <ANN@old.example>".as_bytes(),
    b"ann <other@example.com>",
    b"Two  Spaces, Jr. <two@example.com>",
    b" <>",
    b"<nameless@example.com>",
];
const DATES: [&[u8]; 9] = [
    b"1700000000 +0100",
    b"1700000000 +0100",
    b"1700003600 +0000",
    b"1699999999 -0730",
    b"0 +0000",
    b"4102444800 +1400",
    b"8589934592 -0000",
    b"1500000000 +0545",
    b"1 -1200",
];
// Things found in old repositories, that `git fsck` reports.
const DAMAGED_PEOPLE: [&[u8]; 4] = [
    b"Broken <a> <b@example.com> 1700000000 +0000",
    b"No Date <x@example.com>",
    b"nobody",
    b"Bad zone <z@example.com> 1700000000 +100000",
];

const MESSAGES: [&str; 14] = [
    "one line\n",
    "no final line break",
    "",
    "\n",
    "\n\nstarts with empty lines\n",
    "subject\n\nbody\nTrailer: x\n",
    "ends with empty lines\n\n\n",
    "windows\r\n\r\nline breaks\r\n",
    "the password is hunter2\n",
    "hunter2hunter2",
    "Hunter2 is not it\n",
    "h\u{e9}ros \u{2603} hunter2\n",
    " spaces  \n\t\n x \n",
    "tree 1234\nparent 5678\n\nlooks like headers\n",
];

fn person(random: &mut Random, exotic: bool) -> Vec<u8> {
    if exotic && random.chance(4) {
        return random.pick(&DAMAGED_PEOPLE).to_vec();
    }
    let mut people = PEOPLE.len();
    if !exotic {
        // Other tools take the committer for an author without name.
        people -= 2;
    }
    [PEOPLE[random.below(people)], b" ", *random.pick(&DATES)].concat()
}

fn content(random: &mut Random, before: Option<&[u8]>) -> Vec<u8> {
    let is_lines = |data: &&[u8]| data.starts_with(b"line 0") && data.len() < LARGE;
    if let Some(before) = before.filter(is_lines)
        && random.chance(80)
    {
        // Changes one line.
        let mut lines: Vec<Vec<u8>> = before
            .split_inclusive(|byte| *byte == b'\n')
            .map(<[u8]>::to_vec)
            .collect();
        let index = random.below(lines.len() - 1) + 1;
        match random.below(4) {
            0 => {
                lines.remove(index);
            }
            1 => lines.insert(index, format!("new {}\n", random.below(1000)).into()),
            2 => lines[index] = format!("password=hunter2 {}\n", random.below(5)).into(),
            _ => lines[index] = format!("changed {}\n", random.below(1000)).into(),
        }
        if lines.len() == 1 {
            lines.push(b"again\n".to_vec());
        }
        return lines.concat();
    }
    let number = random.below(30);
    match random.below(12) {
        0 => Vec::new(),
        1 => format!("\0binary {number}").into(),
        2 => format!("\0binary hunter2 {number}").into(),
        3 => format!("windows {number}\r\nhunter2\r\n").into(),
        4 => format!("large {number}\n").repeat(400).into(),
        5 => [b"caf\xe9 hunter2 ", number.to_string().as_bytes()].concat(),
        6 => format!("huntehunter2 hunter {number}").into(),
        _ => (0..8)
            .map(|line| format!("line {line} {number}\n"))
            .collect::<String>()
            .into(),
    }
}

/// Removes the files that would be inside of another file.
pub fn without_clashes(files: Files) -> Files {
    let clashes = |path: &Vec<u8>| {
        (0..path.len()).any(|end| path[end] == b'/' && files.contains_key(&path[..end]))
    };
    let kept = files.iter().filter(|(path, _)| !clashes(path));
    kept.map(|(path, file)| (path.clone(), file.clone()))
        .collect()
}

fn change_files(random: &mut Random, store: &mut Store, files: &mut Files, exotic: bool) {
    let paths = paths();
    for _ in 0..random.below(4) + 1 {
        let path = random.pick(&paths).clone();
        let existing: Vec<Vec<u8>> = files.keys().cloned().collect();
        match random.below(10) {
            0 | 1 if !existing.is_empty() => {
                files.remove(random.pick(&existing));
            }
            2 if !existing.is_empty() => {
                // A rename, sometimes of a file whose content changes too.
                let old = random.pick(&existing);
                let file = files.remove(old).unwrap();
                files.insert(path, file);
            }
            3 if !existing.is_empty() => {
                let file = files.get_mut(random.pick(&existing)).unwrap();
                file.0 = match file.0 {
                    "100644" => "100755",
                    "100755" => "100644",
                    other => other,
                };
            }
            4 => {
                let target = *random.pick(&["a.txt", "hunter2", "../outside", "nowhere/x"]);
                files.insert(path, ("120000", store.add("blob", target)));
            }
            5 if exotic => {
                // A submodule, whose commit is not in this repository.
                let id = store.id("commit", &[random.below(5) as u8]);
                files.insert(path, ("160000", id));
            }
            _ => {
                let path = match random.chance(60) && !existing.is_empty() {
                    true => random.pick(&existing).clone(),
                    false => path,
                };
                let before = files.get(&path).filter(|file| file.0.starts_with("100"));
                let mode = before.map_or("100644", |file| file.0);
                let data = content(random, before.map(|file| store.data(&file.1)));
                files.insert(path, (mode, store.add("blob", data)));
            }
        }
        *files = without_clashes(std::mem::take(files));
    }
}

/// Merges the files of the parents: what changed since `base`, else as in the first one.
fn merge_files(random: &mut Random, base: &Files, parents: &[&Files]) -> Files {
    let mut merged = Files::new();
    let paths: BTreeSet<&Vec<u8>> = parents.iter().flat_map(|files| files.keys()).collect();
    let is_evil = random.chance(20);
    for path in paths {
        let changed = parents
            .iter()
            .find(|files| files.get(path) != base.get(path));
        let source = match is_evil && random.chance(30) {
            true => parents[random.below(parents.len())],
            false => changed.unwrap_or(&parents[0]),
        };
        if let Some(file) = source.get(path) {
            merged.insert(path.clone(), file.clone());
        }
    }
    without_clashes(merged)
}

impl World {
    pub fn generate(random: &mut Random, profile: Profile) -> Self {
        let mut world = Self {
            store: Store {
                sha256: random.chance(20),
                objects: BTreeMap::new(),
            },
            commits: HashMap::new(),
            order: Vec::new(),
            tags: HashMap::new(),
            refs: BTreeMap::new(),
            head: Head::Branch("refs/heads/main"),
            reftable: false,
            profile,
        };
        world.add_commits(random, profile);
        world.add_refs(random, profile);
        world
    }

    /// Whether there is only one branch, without merges.
    pub fn is_linear(&self) -> bool {
        self.profile.linear
    }

    pub fn is_ancestor(&self, ancestor: &str, of: &str) -> bool {
        self.ancestors(of).contains(ancestor)
    }

    /// Itself included.
    pub fn ancestors(&self, of: &str) -> BTreeSet<String> {
        let mut found = BTreeSet::new();
        let mut stack = vec![of.to_owned()];
        while let Some(id) = stack.pop() {
            if found.insert(id.clone()) {
                stack.extend(self.commits[&id].parents.iter().cloned());
            }
        }
        found
    }

    fn add_commits(&mut self, random: &mut Random, profile: Profile) {
        let Profile { linear, exotic, .. } = profile;
        let count = random.below(profile.commits) + 2;
        while self.order.len() < count {
            let mut parents: Vec<String> = Vec::new();
            if let Some(last) = self.order.last() {
                // Recent commits more often, so that histories are not only wide.
                let recent = self.order.len().min(4);
                let some = |random: &mut Random| {
                    self.order[self.order.len() - 1 - random.below(recent)].clone()
                };
                parents = match random.below(100) {
                    _ if linear => vec![last.clone()],
                    0..4 => Vec::new(),
                    4..30 => {
                        let others = if random.chance(20) { 3 } else { 1 };
                        let mut parents = vec![some(random)];
                        for _ in 0..others {
                            let other = some(random);
                            if !parents.contains(&other) {
                                parents.push(other);
                            }
                        }
                        parents
                    }
                    30..45 => vec![some(random)],
                    _ => vec![last.clone()],
                };
            }
            let mut files = match &parents[..] {
                [] => Files::new(),
                [parent] => self.commits[parent].files.clone(),
                parents => {
                    let mut common = self.ancestors(&parents[0]);
                    for parent in parents {
                        let ancestors = self.ancestors(parent);
                        common.retain(|id| ancestors.contains(id));
                    }
                    let base = self.order.iter().rfind(|id| common.contains(*id));
                    let none = Files::new();
                    let base = base.map_or(&none, |id| &self.commits[id].files);
                    let files: Vec<&Files> =
                        parents.iter().map(|id| &self.commits[id].files).collect();
                    merge_files(random, base, &files)
                }
            };
            let changes = match parents.len() {
                0 => 95,
                1 => 88,
                _ => 10,
            };
            if random.chance(changes) {
                change_files(random, &mut self.store, &mut files, exotic);
            }
            if exotic && !parents.is_empty() && random.chance(2) {
                // Written by old tools.
                parents.push(parents[0].clone());
            }
            let commit = self.describe(random, files, parents, exotic);
            let id = commit.store(&mut self.store);
            if self.commits.insert(id.clone(), commit).is_none() {
                self.order.push(id);
            }
        }
    }

    fn describe(
        &self,
        random: &mut Random,
        files: Files,
        parents: Vec<String>,
        exotic: bool,
    ) -> Commit {
        let author = person(random, exotic);
        let committer = match random.chance(60) {
            true => author.clone(),
            false => person(random, exotic),
        };
        let mut commit = Commit {
            files,
            parents,
            author,
            committer,
            headers: Vec::new(),
            body: random.pick(&MESSAGES).as_bytes().to_vec(),
        };
        if random.chance(40) {
            commit
                .body
                .extend(format!("n{}\n", random.below(1000)).bytes());
        }
        match random.below(40) {
            0..4 => {
                commit.headers.push(("encoding", b"ISO-8859-1".to_vec()));
                // `git filter-repo` damages such names.
                let name = if exotic { &b"Andr\xe9"[..] } else { b"Andre" };
                commit.author = [name, b" <andre@old.example> 1700000000 +0100"].concat();
                if !exotic {
                    commit.committer = commit.author.clone();
                }
                commit.body = b"caf\xe9\n\nhunter2 \xe0\n".to_vec();
            }
            4 if exotic => {
                commit.headers.push(("encoding", b"x-unknown".to_vec()));
                commit.body = b"\xff\xfe hunter2".to_vec();
            }
            5 if exotic => commit.headers.push(("encoding", b"UTF-8".to_vec())),
            6 if exotic => commit.body = b"not UTF-8 \xff hunter2\n".to_vec(),
            7 if exotic => commit.body = b"with\0nul hunter2\0end\n".to_vec(),
            8 if exotic => commit.body = "a long message hunter2\n".repeat(3000).into(),
            9 if exotic => {
                commit.headers.push(("encoding", b"ISO-8859-1".to_vec()));
                commit.body = b"caf\xe9 \0 hunter2 \xe0\n".to_vec();
            }
            _ => {}
        }
        if !exotic {
            return commit;
        }
        if commit.parents.len() > 1 && random.chance(20) {
            let tag = format!(
                "object {}\ntype commit\ntag v1\ntagger A <a@b> 1 +0000\n\nm\n{PGP}\n",
                commit.parents[1]
            );
            commit.headers.push(("mergetag", tag.into()));
        }
        if random.chance(8) {
            commit.headers.push(("HG:extra", b"branch:x".to_vec()));
        }
        if random.chance(12) {
            let name = if self.store.sha256 {
                "gpgsig-sha256"
            } else {
                "gpgsig"
            };
            commit.headers.push((name, format!("{PGP}\n").into()));
        }
        commit
    }

    fn add_refs(&mut self, random: &mut Random, profile: Profile) {
        let last = self.order.last().unwrap().clone();
        self.refs.insert("refs/heads/main".into(), last.clone());
        if !profile.linear {
            for name in ["refs/heads/topic/a", "refs/heads/z\u{e9}", "refs/heads/old"] {
                if random.chance(50) {
                    let id = random.pick(&self.order).clone();
                    self.refs.insert(name.into(), id);
                }
            }
            // Most of the history must be reachable.
            let mut reached = BTreeSet::new();
            for id in self.refs.values() {
                reached.extend(self.ancestors(id));
            }
            for (number, id) in self.order.clone().iter().enumerate().rev() {
                if !reached.contains(id) && random.chance(70) {
                    reached.extend(self.ancestors(id));
                    self.refs
                        .insert(format!("refs/heads/side-{number}"), id.clone());
                }
            }
            if random.chance(20) {
                self.head = Head::Detached(random.pick(&self.order).clone());
            }
        }
        self.add_tags(random, profile.exotic);
        if random.chance(40) {
            let id = random.pick(&self.order).clone();
            self.refs.insert("refs/remotes/origin/main".into(), id);
        }
        if random.chance(20) {
            let id = random.pick(&self.order).clone();
            self.refs.insert("refs/custom/keep".into(), id);
        }
    }

    fn add_tags(&mut self, random: &mut Random, exotic: bool) {
        if random.chance(30) {
            let id = random.pick(&self.order).clone();
            self.refs.insert("refs/tags/light".into(), id);
        }
        for name in ["v1", "v2"] {
            if !random.chance(40) {
                continue;
            }
            let mut text = random.pick(&MESSAGES).to_string();
            if !text.is_empty() && !text.ends_with('\n') {
                text.push('\n');
            }
            let mut tag = Tag {
                object: random.pick(&self.order).clone(),
                kind: "commit",
                name,
                tagger: Some([PEOPLE[random.below(3)], b" ", *random.pick(&DATES)].concat()),
                text: text.into(),
                signature: TAG_SIGNATURES[if exotic { random.below(3) } else { 0 }],
            };
            if exotic {
                match random.below(12) {
                    0 => tag.tagger = None,
                    1 => {
                        tag.object = self.store.tree(&self.commits[&tag.object].files.clone());
                        tag.kind = "tree";
                    }
                    2 => {
                        tag.object = self.store.add("blob", "a tagged blob, hunter2");
                        tag.kind = "blob";
                    }
                    _ => {}
                }
            }
            let mut id = tag.store(&mut self.store);
            self.tags.insert(id.clone(), tag.clone());
            if exotic && random.chance(30) {
                let outer = Tag {
                    object: id,
                    kind: "tag",
                    text: "a tag of a tag\n".into(),
                    signature: TAG_SIGNATURES[random.below(3)],
                    ..tag
                };
                id = outer.store(&mut self.store);
                self.tags.insert(id.clone(), outer);
            }
            self.refs.insert(format!("refs/tags/{name}"), id);
        }
    }

    /// Writes the repository to the disk, and checks out its files.
    pub fn create(&mut self, random: &mut Random, sandbox: &Sandbox, name: &str) -> TestRepo {
        let mut options = Vec::new();
        if self.store.sha256 {
            options.push("--object-format=sha256");
        }
        // Since git 2.45.
        let help = sandbox.at(sandbox.path()).try_run(&["init", "-h"]);
        let knows_reftable = [help.stdout, help.stderr].concat().contains("--ref-format");
        self.reftable = knows_reftable && random.chance(20);
        if self.reftable {
            options.push("--ref-format=reftable");
        }
        let repo = sandbox.init(name, &options);
        let empty = self.store.tree(&Files::new());
        self.store.write_to(&repo.path().join(".git"));
        assert!(!empty.is_empty());
        let mut input = Vec::new();
        for (name, id) in &self.refs {
            input.extend_from_slice(format!("create {name}\0{id}\0").as_bytes());
        }
        repo.run_with_stdin(&["update-ref", "--stdin", "-z"], &input);
        if let Head::Detached(id) = &self.head {
            repo.run(&["update-ref", "--no-deref", "HEAD", id]);
        }
        if random.chance(50) {
            repo.run(&["repack", "-a", "-d", "-q"]);
        }
        if random.chance(50) {
            repo.run(&["pack-refs", "--all"]);
        }
        if random.chance(30) {
            repo.run(&["commit-graph", "write", "--reachable"]);
        }
        repo.run(&["reset", "--hard", "--quiet"]);
        repo
    }
}
