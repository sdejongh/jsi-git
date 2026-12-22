//! Reading the state of a repository: refs, stashes, operation in progress, index and files.

use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::SystemTime,
};

use serde::{Deserialize, Serialize};

use super::{SnapshotRequest, Uncovered, UncoveredReason};
use crate::{
    error::{GitError, GitErrorKind, Result},
    path::{RepoPath, os_string_from_bytes},
    runner::Git,
    text,
};

/// Files of the git directory that describe an operation in progress.
const OPERATION_FILES: [&str; 14] = [
    "MERGE_HEAD",
    "MERGE_MODE",
    "MERGE_MSG",
    "MERGE_RR",
    "SQUASH_MSG",
    "MERGE_LABELS", // Since git 2.98
    "BISECT_ANCESTORS_OK",
    "BISECT_FIRST_PARENT",
    "BISECT_LOG",
    "BISECT_NAMES",
    "BISECT_RESET_WHEN_FOUND", // Since git 2.98
    "BISECT_RUN",
    "BISECT_START",
    "BISECT_TERMS",
];
const OPERATION_DIRECTORIES: [&str; 3] = ["rebase-merge", "rebase-apply", "sequencer"];

/// Refs outside `refs/`, which describe an operation in progress as well.
const OPERATION_REFS: [&str; 7] = [
    "AUTO_MERGE",
    "BISECT_EXPECTED_REV",
    "BISECT_HEAD",
    "CHERRY_PICK_HEAD",
    "MERGE_AUTOSTASH",
    "REBASE_HEAD",
    "REVERT_HEAD",
];

const GITLINK: &str = "160000";

/// Where a repository is.
pub struct Place {
    /// Bound to the root of the worktree.
    pub git: Git,
    /// The same for our own bookkeeping, which hooks must not see or refuse.
    pub internal: Git,
    pub git_dir: PathBuf,
    /// Which worktree this is: its git directory relative to the common one, empty for the main
    /// worktree. Stays the same when the repository is moved.
    pub worktree_name: String,
    pub is_bare: bool,
    /// Length of object ids.
    pub oid_length: usize,
}

impl Place {
    pub async fn find(git: &Git) -> Result<Self> {
        let flags = git
            .read("rev-parse")
            .args(["--is-inside-work-tree", "--show-object-format"])
            .run()
            .await?
            .text();
        let git_dir = rev_parse_path(git, "--git-dir").await?;
        let common_dir = rev_parse_path(git, "--git-common-dir").await?;
        let worktree_name = git_dir
            .strip_prefix(&common_dir)
            .map(|name| text::escape(name.as_os_str().as_encoded_bytes()).replace('\\', "/"))
            .unwrap_or_default();
        Ok(Self {
            git: git.with_config("submodule.recurse", "false"),
            internal: git
                .with_config("core.hooksPath", "/dev/null")
                .with_config("submodule.recurse", "false")
                // The saved index must not depend on other files or on a daemon.
                .with_config("core.splitIndex", "false")
                .with_config("core.fsmonitor", "false")
                .with_config("core.untrackedCache", "false"),
            git_dir,
            worktree_name,
            is_bare: !flags.starts_with("true"),
            oid_length: if flags.ends_with("sha256") { 64 } else { 40 },
        })
    }

    pub fn root(&self) -> &Path {
        self.git.cwd()
    }

    pub fn index_path(&self) -> PathBuf {
        self.git_dir.join("index")
    }

    /// The id that means "no object".
    pub fn no_oid(&self) -> String {
        "0".repeat(self.oid_length)
    }

    /// A temporary directory on the same disk as the repository, where its content may go.
    pub fn temporary(&self) -> Result<TemporaryDirectory> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let number = NEXT.fetch_add(1, Ordering::Relaxed);
        let name = format!("{TEMPORARY_PREFIX}{}-{number}", std::process::id());
        let path = self.git_dir.join(name);
        fs::create_dir(&path)?;
        Ok(TemporaryDirectory(path))
    }
}

pub const TEMPORARY_PREFIX: &str = "jsi-git-tmp-";

pub struct TemporaryDirectory(PathBuf);

impl TemporaryDirectory {
    pub fn join(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for TemporaryDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

async fn rev_parse_path(git: &Git, option: &str) -> Result<PathBuf> {
    let output = git
        .read("rev-parse")
        .args(["--path-format=absolute", option])
        .run()
        .await?
        .stdout;
    let path = output.strip_suffix(b"\n").unwrap_or(&output);
    os_string_from_bytes(path.to_vec()).map(PathBuf::from)
}

/// Which part of the state is recorded, at each step of the life of a restore point.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scope {
    /// Full names, or prefixes ending with `/`.
    pub refs: Vec<String>,
    pub worktree: bool,
    /// Ignored files to record as well.
    pub ignored: Vec<RepoPath>,
    pub max_bytes: u64,
}

impl Scope {
    pub async fn new(place: &Place, request: &SnapshotRequest) -> Result<Self> {
        let mut refs = request.refs.clone();
        if let HeadState::Symbolic { target } = read_head(&place.git).await? {
            refs.push(target);
        }
        refs.sort();
        refs.dedup();
        for name in &refs {
            let valid = name.starts_with("refs/")
                && !name.bytes().any(|byte| b"*?[\\ \n\0".contains(&byte))
                && !name.starts_with("refs/jsi-git");
            if !valid {
                return Err(GitError::invalid(format!("invalid ref '{name}'")));
            }
        }
        Ok(Self {
            refs,
            worktree: request.worktree && !place.is_bare,
            ignored: request.ignored.clone(),
            max_bytes: request.max_bytes,
        })
    }

    fn contains(&self, name: &str) -> bool {
        self.refs.iter().any(|scope| {
            name == scope || (scope.ends_with('/') && name.starts_with(scope.as_str()))
        })
    }

    fn has_stashes(&self) -> bool {
        self.contains("refs/stash")
    }

    /// Whether all the refs of a remote are recorded, so that it can be restored as a whole.
    fn has_remote(&self, name: &str) -> bool {
        let refs = format!("refs/remotes/{name}/");
        let covers = |prefix: &String| prefix.ends_with('/') && refs.starts_with(prefix.as_str());
        self.refs.iter().any(covers)
    }

    fn has_branches(&self) -> bool {
        self.refs.iter().any(|name| name.starts_with("refs/heads/"))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum HeadState {
    Symbolic { target: String },
    Detached { oid: String },
}

impl HeadState {
    pub fn label(&self) -> String {
        match self {
            Self::Symbolic { target } => target
                .strip_prefix("refs/heads/")
                .unwrap_or(target)
                .to_owned(),
            Self::Detached { oid } => oid.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Stash {
    pub oid: String,
    pub message: String,
}

/// A merge, rebase, cherry-pick, revert, bisect or `am` in progress.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OperationState {
    /// Path in the git directory, and the blob with its content.
    pub files: BTreeMap<String, String>,
    pub refs: BTreeMap<String, String>,
}

/// A variable of the configuration. It has no value when written without `=`.
pub type Variable = (String, Option<String>);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IndexEntry {
    /// Letter of `ls-files -v`: tells about skip-worktree and assume-unchanged.
    pub tag: char,
    pub mode: String,
    pub oid: String,
    pub stage: u8,
    pub intent_to_add: bool,
}

pub type IndexEntries = BTreeMap<RepoPath, Vec<IndexEntry>>;

/// A file of the worktree that is not simply what the index says.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum WorkFile {
    /// Tracked, and deleted from the worktree.
    Missing,
    File {
        oid: String,
        size: u64,
        /// Permissions. Always the same on Windows.
        mode: u32,
    },
    Link {
        oid: String,
        size: u64,
    },
}

/// What is at a path of the worktree.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum Content {
    Absent,
    /// There is an ignored file, or was one. Its content is unknown.
    Ignored,
    /// Not recorded: see [`Uncovered`]. Also stands for submodules.
    Unknown,
    /// What the index says, once converted as the attributes require.
    Clean {
        oid: String,
        mode: String,
    },
    File {
        oid: String,
        size: u64,
        mode: u32,
    },
    Link {
        oid: String,
        size: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub scope: Scope,
    pub head: HeadState,
    /// Without the symbolic ones.
    pub refs: BTreeMap<String, String>,
    /// Variables of each branch and remote, by section, such as `branch.main`.
    pub config: BTreeMap<String, Vec<Variable>>,
    /// The latest first. `None` if they are not part of the scope.
    pub stashes: Option<Vec<Stash>>,
    pub operation: OperationState,
    /// The blob with the index file. `None` if there is no such file, or if it was not saved.
    pub index: Option<String>,
    /// When the index was written, in seconds. Git only trusts what the index says about a file if
    /// that file is older, so the index must be put back with this date. 0 if unknown.
    #[serde(default)]
    pub index_time: u64,
    pub intent_to_add: BTreeSet<RepoPath>,
    pub files: BTreeMap<RepoPath, WorkFile>,
    /// Those that end with `/` are whole directories.
    pub ignored: BTreeSet<RepoPath>,
    pub uncovered: Vec<Uncovered>,
}

impl State {
    pub fn content(&self, path: &RepoPath, index: &IndexEntries) -> Content {
        if let Some(file) = self.files.get(path) {
            return match file.clone() {
                WorkFile::Missing => Content::Absent,
                WorkFile::File { oid, size, mode } => Content::File { oid, size, mode },
                WorkFile::Link { oid, size } => Content::Link { oid, size },
            };
        }
        let directories = || {
            let bytes = path.as_bytes();
            (0..bytes.len())
                .filter(move |end| bytes[*end] == b'/')
                .map(move |end| RepoPath::from_git(&bytes[..=end]))
        };
        let uncovered = |path: &RepoPath| self.uncovered.iter().any(|item| item.path == *path);
        if !self.uncovered.is_empty()
            && (uncovered(path) || directories().any(|dir| uncovered(&dir)))
        {
            return Content::Unknown;
        }
        if let Some(entry) = index.get(path).and_then(|entries| entries.first()) {
            return match entry {
                entry if entry.mode == GITLINK => Content::Unknown,
                // It would be in `files` if it was in the worktree.
                entry if entry.tag.eq_ignore_ascii_case(&'S') => Content::Absent,
                entry => Content::Clean {
                    oid: entry.oid.clone(),
                    mode: entry.mode.clone(),
                },
            };
        }
        // Git does not look into a submodule: it did not say that the file was there.
        let is_submodule = |dir: RepoPath| {
            let bytes = dir.as_bytes();
            let entries = index.get(&RepoPath::from_git(&bytes[..bytes.len() - 1]));
            entries.is_some_and(|entries| entries.iter().any(|entry| entry.mode == GITLINK))
        };
        if directories().any(is_submodule) {
            return Content::Unknown;
        }
        if self.ignored.contains(path) || directories().any(|dir| self.ignored.contains(&dir)) {
            return Content::Ignored;
        }
        Content::Absent
    }
}

/// The state, and what is needed to save it.
pub struct Captured {
    pub state: State,
    pub index: IndexEntries,
    /// Changes with the content of the index, but not with its other data.
    pub index_fingerprint: String,
    /// Tree with the content of the index.
    pub index_tree: Option<String>,
    /// Other blobs the state refers to.
    pub blobs: BTreeSet<String>,
    /// Objects of any kind the state may refer to, possibly missing.
    pub mentioned: BTreeSet<String>,
}

/// Reads the state. Its objects are only written to the repository if `write` is set.
pub async fn capture(place: &Place, scope: &Scope, write: bool) -> Result<Captured> {
    capture_with(place, scope, &BTreeSet::new(), write).await
}

/// The same, recording the content of the files at `also` even if they are ignored.
pub async fn capture_with(
    place: &Place,
    scope: &Scope,
    also: &BTreeSet<RepoPath>,
    write: bool,
) -> Result<Captured> {
    const ATTEMPTS: usize = 3;
    for _ in 0..ATTEMPTS {
        if let Some(captured) = try_capture(place, scope, also, write).await? {
            return Ok(captured);
        }
    }
    Err(GitError::new(
        GitErrorKind::StaleDiff,
        "files keep changing while they are being saved",
    ))
}

/// `None` if a file changed at the same time.
async fn try_capture(
    place: &Place,
    scope: &Scope,
    also: &BTreeSet<RepoPath>,
    write: bool,
) -> Result<Option<Captured>> {
    let git = &place.git;
    let head = read_head(git).await?;
    let refs = read_refs(git, scope).await?;
    let stashes = match scope.has_stashes() {
        true => Some(read_stashes(git).await?),
        false => None,
    };
    let mut captured = Captured {
        state: State {
            scope: scope.clone(),
            head,
            refs,
            config: read_config(git, scope).await?,
            stashes,
            operation: OperationState::default(),
            index: None,
            index_time: 0,
            intent_to_add: BTreeSet::new(),
            files: BTreeMap::new(),
            ignored: BTreeSet::new(),
            uncovered: Vec::new(),
        },
        index: IndexEntries::new(),
        index_fingerprint: String::new(),
        index_tree: None,
        blobs: BTreeSet::new(),
        mentioned: BTreeSet::new(),
    };
    captured
        .mentioned
        .extend(captured.state.refs.values().cloned());
    if let HeadState::Detached { oid } = &captured.state.head {
        captured.mentioned.insert(oid.clone());
    }
    let stashes = captured.state.stashes.iter().flatten();
    captured
        .mentioned
        .extend(stashes.map(|stash| stash.oid.clone()));

    if scope.worktree && !capture_worktree(place, scope, also, write, &mut captured).await? {
        return Ok(None);
    }
    Ok(Some(captured))
}

async fn capture_worktree(
    place: &Place,
    scope: &Scope,
    also: &BTreeSet<RepoPath>,
    write: bool,
    captured: &mut Captured,
) -> Result<bool> {
    let temporary = place.temporary()?;
    let mut to_hash = Vec::new();

    let operation = read_operation(place).await?;
    for (_, content) in &operation.files {
        mentioned_oids(content, place.oid_length, &mut captured.mentioned);
    }
    captured.mentioned.extend(operation.refs.values().cloned());
    for (number, (_, content)) in operation.files.iter().enumerate() {
        let path = temporary.join(&format!("operation-{number}"));
        fs::write(&path, content)?;
        to_hash.push(native_bytes(&path));
    }

    // The index
    let index_file = if place.index_path().exists() {
        let copy = if write {
            let copy = temporary.join("index");
            let modified = copy_index(place, &copy).await?;
            let since_epoch = modified.duration_since(SystemTime::UNIX_EPOCH);
            captured.state.index_time = since_epoch.map_or(0, |time| time.as_secs());
            to_hash.push(native_bytes(&copy));
            copy
        } else {
            place.index_path()
        };
        captured.index = read_index(&place.internal, &copy, &BTreeSet::new()).await?;
        if write {
            let resolved = read_resolved_blobs(&place.internal, &copy).await?;
            captured.mentioned.extend(resolved);
        }
        Some(copy)
    } else {
        None
    };

    // The files
    let found = scan_worktree(place, scope, also, captured).await?;
    let state = &mut captured.state;
    state.intent_to_add = found.intent_to_add;
    state.uncovered = found.uncovered;
    for path in &state.intent_to_add {
        for entry in captured.index.get_mut(path).into_iter().flatten() {
            entry.intent_to_add = true;
        }
    }
    let mut files: Vec<(RepoPath, Stamp)> = Vec::new();
    let mut total = 0;
    for (path, is_tracked) in found.candidates {
        let absolute = path.under(place.root())?;
        let uncovered = |reason| Uncovered {
            path: path.clone(),
            reason,
            is_tracked,
        };
        let stamp = match Stamp::read(place.root(), &path) {
            Ok(Some(stamp)) => stamp,
            Ok(None) => {
                if is_tracked {
                    state.files.insert(path, WorkFile::Missing);
                }
                continue;
            }
            Err(_) => {
                state.uncovered.push(uncovered(UncoveredReason::Unreadable));
                continue;
            }
        };
        total += stamp.size;
        if total > scope.max_bytes {
            total -= stamp.size;
            state.uncovered.push(uncovered(UncoveredReason::TooLarge));
            continue;
        }
        if stamp.is_link {
            let copy = temporary.join(&format!("link-{}", files.len()));
            let Ok(target) = fs::read_link(&absolute) else {
                return Ok(false);
            };
            fs::write(&copy, target.as_os_str().as_encoded_bytes())?;
            to_hash.push(native_bytes(&copy));
        } else if fs::File::open(&absolute).is_err() {
            state.uncovered.push(uncovered(UncoveredReason::Unreadable));
            continue;
        } else {
            to_hash.push(path.as_bytes().to_vec());
        }
        files.push((path, stamp));
    }

    let mut oids = hash_files(&place.internal, &to_hash, write)
        .await?
        .into_iter();
    let mut next_oid = || {
        oids.next()
            .ok_or_else(|| GitError::parse("object ids", "one is missing"))
    };
    for (name, _) in operation.files {
        let oid = next_oid()?;
        captured.blobs.insert(oid.clone());
        state.operation.files.insert(name, oid);
    }
    state.operation.refs = operation.refs;
    if write && index_file.is_some() {
        state.index = Some(next_oid()?);
    }
    for (path, stamp) in files {
        if Stamp::read(place.root(), &path).ok().flatten() != Some(stamp.clone()) {
            return Ok(false);
        }
        let oid = next_oid()?;
        captured.blobs.insert(oid.clone());
        let size = stamp.size;
        let file = if stamp.is_link {
            WorkFile::Link { oid, size }
        } else {
            WorkFile::File {
                oid,
                size,
                mode: stamp.mode,
            }
        };
        state.files.insert(path, file);
    }
    state.ignored = read_ignored(&place.git)
        .await?
        .into_iter()
        .filter(|path| !state.files.contains_key(path))
        .collect();

    captured.index_fingerprint = fingerprint(&place.internal, &captured.index).await?;
    if write && let Some(index) = &index_file {
        captured.index_tree = Some(write_tree(place, &temporary, index, captured).await?);
    }
    Ok(true)
}

pub async fn read_head(git: &Git) -> Result<HeadState> {
    let symbolic = git
        .read("symbolic-ref")
        .args(["--quiet", "HEAD"])
        .ok_codes(&[0, 1])
        .run()
        .await?;
    if symbolic.success() {
        return Ok(HeadState::Symbolic {
            target: utf8(symbolic.stdout.trim_ascii_end().to_vec(), "HEAD")?,
        });
    }
    let oid = git
        .read("rev-parse")
        .args(["--verify", "HEAD"])
        .run()
        .await?
        .text();
    Ok(HeadState::Detached { oid })
}

async fn read_refs(git: &Git, scope: &Scope) -> Result<BTreeMap<String, String>> {
    let output = git
        .read("for-each-ref")
        .arg("--format=%(refname)%00%(objectname)%00%(symref)")
        .revs(&scope.refs)
        .run()
        .await?;
    let mut refs = BTreeMap::new();
    for line in output.stdout.split(|byte| *byte == b'\n') {
        let mut fields = line.split(|byte| *byte == 0);
        let (Some(name), Some(oid), Some(target)) = (fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        let name = utf8(name.to_vec(), "a ref name")?;
        // The pattern `refs/heads/a` also finds `refs/heads/a/b`.
        if target.is_empty() && name != "refs/stash" && scope.contains(&name) {
            refs.insert(name, utf8(oid.to_vec(), "an object id")?);
        }
    }
    Ok(refs)
}

pub async fn read_stashes(git: &Git) -> Result<Vec<Stash>> {
    let output = git
        .read("stash")
        .args(["list", "-z", "--format=%H%x00%gs"])
        .run()
        .await?;
    let fields: Vec<&[u8]> = output.nul_fields().collect();
    let (pairs, _) = fields.as_chunks();
    pairs
        .iter()
        .map(|[oid, message]| {
            Ok(Stash {
                oid: utf8(oid.to_vec(), "an object id")?,
                message: text::lossy(message),
            })
        })
        .collect()
}

/// The local configuration of the branches and remotes whose refs are recorded.
async fn read_config(git: &Git, scope: &Scope) -> Result<BTreeMap<String, Vec<Variable>>> {
    let output = git
        .read("config")
        .args(["--local", "--null", "--get-regexp", r"^(branch|remote)\."])
        .ok_codes(&[0, 1])
        .run()
        .await?;
    let mut config: BTreeMap<String, Vec<Variable>> = BTreeMap::new();
    for record in output.nul_fields() {
        // Not worth failing for: only the restoration of this variable is lost.
        let Ok(record) = std::str::from_utf8(record) else {
            continue;
        };
        let (key, value) = match record.split_once('\n') {
            Some((key, value)) => (key, Some(value.to_owned())),
            None => (record, None),
        };
        // `branch.<name>.<variable>`, unlike `branch.sort`
        let Some((section, _)) = key.rsplit_once('.') else {
            continue;
        };
        let is_covered = match section.split_once('.') {
            Some(("branch", _)) => scope.has_branches(),
            Some(("remote", name)) => scope.has_remote(name),
            _ => false,
        };
        if is_covered {
            let variables = config.entry(section.to_owned()).or_default();
            variables.push((key.to_owned(), value));
        }
    }
    Ok(config)
}

/// The operation in progress, with the content of its files.
struct Operation {
    files: Vec<(String, Vec<u8>)>,
    refs: BTreeMap<String, String>,
}

async fn read_operation(place: &Place) -> Result<Operation> {
    let mut names: Vec<String> = OPERATION_FILES.map(str::to_owned).to_vec();
    for directory in OPERATION_DIRECTORIES {
        list_files(&place.git_dir, directory, &mut names);
    }
    let mut files = Vec::new();
    for name in names {
        match fs::read(place.git_dir.join(&name)) {
            Ok(content) => files.push((name, content)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }

    let is_reftable = place.git_dir.join("reftable").exists();
    let mut refs = BTreeMap::new();
    for name in OPERATION_REFS {
        if !is_reftable && !place.git_dir.join(name).exists() {
            continue;
        }
        let output = place
            .git
            .read("rev-parse")
            .args(["--verify", "--quiet"])
            .rev(name)
            .output()
            .await?;
        if output.success() {
            refs.insert(name.to_owned(), output.text());
        }
    }
    Ok(Operation { files, refs })
}

/// Names of the files under a directory of the git directory. Git only uses plain names there.
fn list_files(git_dir: &Path, directory: &str, names: &mut Vec<String>) {
    for entry in fs::read_dir(git_dir.join(directory))
        .into_iter()
        .flatten()
        .flatten()
    {
        let name = format!("{directory}/{}", entry.file_name().to_string_lossy());
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            list_files(git_dir, &name, names);
        } else {
            names.push(name);
        }
    }
}

/// Deletes all traces of an operation in progress.
pub fn remove_operation_files(git_dir: &Path) -> io::Result<()> {
    let ignore_missing = |result: io::Result<()>| match result {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other,
    };
    for name in OPERATION_FILES {
        ignore_missing(fs::remove_file(git_dir.join(name)))?;
    }
    for name in OPERATION_DIRECTORIES {
        ignore_missing(fs::remove_dir_all(git_dir.join(name)))?;
    }
    Ok(())
}

/// Adds everything that looks like an object id.
fn mentioned_oids(content: &[u8], length: usize, found: &mut BTreeSet<String>) {
    for word in content.split(|byte| !byte.is_ascii_hexdigit()) {
        if word.len() == length && word.iter().any(|byte| *byte != b'0') {
            found.insert(text::lossy(word));
        }
    }
}

/// Copies the index in a form that does not depend on anything else. Returns the date of the
/// original.
async fn copy_index(place: &Place, copy: &Path) -> Result<SystemTime> {
    let modified = fs::metadata(place.index_path())?.modified()?;
    fs::copy(place.index_path(), copy)?;
    // Git compares this time with those in the index to know which entries it can trust. With a
    // later time, a file modified right after it was staged would seem unmodified.
    fs::File::options()
        .write(true)
        .open(copy)?
        .set_modified(modified)?;
    place
        .internal
        .write("update-index")
        .arg("--force-write-index")
        .env("GIT_INDEX_FILE", copy)
        .run()
        .await?;
    Ok(modified)
}

/// Reads an index file.
pub async fn read_index(
    git: &Git,
    file: &Path,
    intent_to_add: &BTreeSet<RepoPath>,
) -> Result<IndexEntries> {
    let output = git
        .read("ls-files")
        .args(["--stage", "-v", "-z"])
        .env("GIT_INDEX_FILE", file)
        .run()
        .await?;
    let mut entries = IndexEntries::new();
    for record in output.nul_fields() {
        let unexpected = || GitError::parse("the index", record.escape_ascii());
        let tab = record
            .iter()
            .position(|byte| *byte == b'\t')
            .ok_or_else(unexpected)?;
        let path = RepoPath::from_git(&record[tab + 1..]);
        let data = std::str::from_utf8(&record[..tab]).map_err(|_| unexpected())?;
        let [tag, mode, oid, stage] = data.split(' ').collect::<Vec<_>>()[..] else {
            return Err(unexpected());
        };
        let entry = IndexEntry {
            tag: tag.chars().next().ok_or_else(unexpected)?,
            mode: mode.to_owned(),
            oid: oid.to_owned(),
            stage: stage.parse().map_err(|_| unexpected())?,
            intent_to_add: intent_to_add.contains(&path),
        };
        entries.entry(path).or_default().push(entry);
    }
    Ok(entries)
}

/// Blobs of the conflicts already resolved, which the index keeps to be able to restore them.
async fn read_resolved_blobs(git: &Git, file: &Path) -> Result<Vec<String>> {
    let output = git
        .read("ls-files")
        .args(["--resolve-undo", "-z"])
        .env("GIT_INDEX_FILE", file)
        .run()
        .await?;
    let oids = output.nul_fields().filter_map(|record| {
        let oid = record.split(|byte| *byte == b' ').nth(1)?;
        Some(text::lossy(oid))
    });
    Ok(oids.collect())
}

pub async fn fingerprint(git: &Git, index: &IndexEntries) -> Result<String> {
    let mut listing = Vec::new();
    for (path, entries) in index {
        for entry in entries {
            let IndexEntry {
                tag,
                mode,
                oid,
                stage,
                intent_to_add,
            } = entry;
            listing.extend_from_slice(
                format!("{tag} {mode} {oid} {stage} {intent_to_add}\t").as_bytes(),
            );
            listing.extend_from_slice(path.as_bytes());
            listing.push(0);
        }
    }
    let output = git
        .read("hash-object")
        .arg("--stdin")
        .stdin(listing)
        .run()
        .await?;
    Ok(output.text())
}

/// Writes the content of the index as a tree. The versions in conflict go with the other blobs.
async fn write_tree(
    place: &Place,
    temporary: &TemporaryDirectory,
    index: &Path,
    captured: &mut Captured,
) -> Result<String> {
    let mut removed = Vec::new();
    for (path, entries) in &captured.index {
        if entries.iter().any(|entry| entry.stage != 0) {
            removed.extend_from_slice(format!("0 {}\t", place.no_oid()).as_bytes());
            removed.extend_from_slice(path.as_bytes());
            removed.push(0);
            let blobs = entries.iter().filter(|entry| entry.mode != GITLINK);
            captured
                .mentioned
                .extend(blobs.map(|entry| entry.oid.clone()));
        }
    }
    let merged = temporary.join("merged-index");
    let file = if removed.is_empty() {
        index
    } else {
        fs::copy(index, &merged)?;
        place
            .internal
            .write("update-index")
            .args(["-z", "--index-info"])
            .env("GIT_INDEX_FILE", &merged)
            .stdin(removed)
            .run()
            .await?;
        &merged
    };
    let output = place
        .internal
        .write("write-tree")
        .env("GIT_INDEX_FILE", file)
        .run()
        .await?;
    Ok(output.text())
}

struct Found {
    /// Files to record, and whether they are tracked.
    candidates: BTreeMap<RepoPath, bool>,
    intent_to_add: BTreeSet<RepoPath>,
    uncovered: Vec<Uncovered>,
}

async fn scan_worktree(
    place: &Place,
    scope: &Scope,
    also: &BTreeSet<RepoPath>,
    captured: &Captured,
) -> Result<Found> {
    let output = place
        .git
        .read("status")
        .args([
            "--porcelain=v2",
            "-z",
            "--untracked-files=all",
            "--no-renames",
            "--ignore-submodules=none",
        ])
        .run()
        .await?;
    let mut found = Found {
        candidates: BTreeMap::new(),
        intent_to_add: BTreeSet::new(),
        uncovered: Vec::new(),
    };
    for record in output.nul_fields() {
        let unexpected = || GitError::parse("the status", record.escape_ascii());
        let (fields, mode_field) = match record.first() {
            Some(b'?') => {
                let path = RepoPath::from_git(record.get(2..).ok_or_else(unexpected)?);
                if path.as_bytes().ends_with(b"/") {
                    found.uncovered.push(Uncovered {
                        path,
                        reason: UncoveredReason::NestedRepository,
                        is_tracked: false,
                    });
                } else {
                    found.candidates.insert(path, false);
                }
                continue;
            }
            Some(b'1') => (9, 5),
            Some(b'u') => (11, 6),
            _ => return Err(unexpected()),
        };
        let fields: Vec<&[u8]> = record.splitn(fields, |byte| *byte == b' ').collect();
        let (Some([_, change]), Some(submodule), Some(mode), Some(path)) = (
            fields.get(1),
            fields.get(2),
            fields.get(mode_field),
            fields.last(),
        ) else {
            return Err(unexpected());
        };
        let path = RepoPath::from_git(*path);
        let is_submodule = fields[3..=mode_field].contains(&GITLINK.as_bytes());
        if is_submodule && (*change != b'.' || submodule.starts_with(b"S") && *submodule != b"S...")
        {
            found.uncovered.push(Uncovered {
                path,
                reason: UncoveredReason::Submodule,
                is_tracked: true,
            });
            continue;
        }
        if is_submodule || (*change == b'.' && record[0] == b'1') {
            continue;
        }
        if *change == b'A' && record[0] == b'1' && *mode != b"000000" {
            found.intent_to_add.insert(path.clone());
        }
        found.candidates.insert(path, true);
    }
    for line in output.stderr.lines() {
        // Such a directory is absent from the list, and only this warning tells it. Same words from
        // git 2.40 to 2.98. A test checks it.
        if let Some(rest) = line.strip_prefix("warning: could not open directory '")
            && let Some(end) = rest.rfind("': ")
        {
            found.uncovered.push(Uncovered {
                path: RepoPath::from_git(&rest.as_bytes()[..end]),
                reason: UncoveredReason::Unreadable,
                is_tracked: false,
            });
        }
    }

    // Git does not look at the files with these flags, but some operations overwrite them.
    for (path, entries) in &captured.index {
        let flagged = |entry: &IndexEntry| entry.tag == 'S' || entry.tag.is_ascii_lowercase();
        if entries
            .iter()
            .any(|entry| flagged(entry) && entry.mode != GITLINK)
            && matches!(Stamp::read(place.root(), path), Ok(Some(_)))
        {
            found.candidates.insert(path.clone(), true);
        }
    }

    let is_tracked = |path: &RepoPath| captured.index.contains_key(path);
    for path in &scope.ignored {
        let mut files = Vec::new();
        walk(place.root(), path, &mut files, &mut found.uncovered);
        for path in files {
            if !is_tracked(&path) {
                found.candidates.insert(path, false);
            }
        }
    }
    for path in also {
        if !is_tracked(path) && matches!(Stamp::read(place.root(), path), Ok(Some(_))) {
            found.candidates.insert(path.clone(), false);
        }
    }
    Ok(found)
}

/// Lists the files at or under a path of the worktree.
fn walk(root: &Path, path: &RepoPath, files: &mut Vec<RepoPath>, uncovered: &mut Vec<Uncovered>) {
    let bytes = path.as_bytes();
    let bytes = bytes.strip_suffix(b"/").unwrap_or(bytes);
    let path = RepoPath::from_git(bytes);
    let mut not_covered = |reason| {
        uncovered.push(Uncovered {
            path: path.clone(),
            reason,
            is_tracked: false,
        });
    };
    match Stamp::read(root, &path) {
        Ok(Some(_)) => {
            files.push(path);
            return;
        }
        Err(_) => return not_covered(UncoveredReason::Unreadable),
        Ok(None) => {}
    }
    let Ok(directory) = path.under(root) else {
        return;
    };
    if !directory.symlink_metadata().is_ok_and(|data| data.is_dir()) {
        return;
    }
    if directory.join(".git").exists() {
        return not_covered(UncoveredReason::NestedRepository);
    }
    let Ok(entries) = fs::read_dir(directory) else {
        return not_covered(UncoveredReason::Unreadable);
    };
    for entry in entries.flatten() {
        let mut child = bytes.to_vec();
        child.push(b'/');
        child.extend_from_slice(entry.file_name().as_encoded_bytes());
        walk(root, &RepoPath::from_git(child), files, uncovered);
    }
}

async fn read_ignored(git: &Git) -> Result<BTreeSet<RepoPath>> {
    let output = git
        .read("ls-files")
        .args([
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
            "-z",
        ])
        .run()
        .await?;
    Ok(output.nul_fields().map(RepoPath::from_git).collect())
}

/// Tells whether a file was modified, without reading it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stamp {
    pub is_link: bool,
    pub size: u64,
    pub mode: u32,
    modified: Option<SystemTime>,
    /// Inode and time of the last change of its data, on Unix.
    identity: (u64, i64, i64),
}

impl Stamp {
    /// `None` if there is no file: nothing, or a directory.
    pub fn read(root: &Path, path: &RepoPath) -> io::Result<Option<Self>> {
        // Through a symbolic link, this would be another file.
        if first_non_directory(root, path)?.is_some() {
            return Ok(None);
        }
        let native = path.under(root).map_err(io::Error::other)?;
        let data = match native.symlink_metadata() {
            Ok(data) if data.is_dir() => return Ok(None),
            Ok(data) => data,
            Err(error) if is_missing(&error) => return Ok(None),
            Err(error) => return Err(error),
        };
        #[cfg(unix)]
        let (mode, identity) = {
            use std::os::unix::fs::MetadataExt;
            (
                data.mode() & 0o7777,
                (data.ino(), data.ctime(), data.ctime_nsec()),
            )
        };
        #[cfg(not(unix))]
        let (mode, identity) = (0o644, (0, 0, 0));
        Ok(Some(Self {
            is_link: data.is_symlink(),
            size: data.len(),
            mode,
            modified: data.modified().ok(),
            identity,
        }))
    }
}

/// The first parent of a path that exists and is not a directory. It hides the path.
pub fn first_non_directory(root: &Path, path: &RepoPath) -> io::Result<Option<RepoPath>> {
    let bytes = path.as_bytes();
    let body = bytes.strip_suffix(b"/").unwrap_or(bytes);
    for end in (0..body.len()).filter(|end| body[*end] == b'/') {
        let parent = RepoPath::from_git(&body[..end]);
        match parent
            .under(root)
            .map_err(io::Error::other)?
            .symlink_metadata()
        {
            Ok(data) if data.is_dir() => {}
            Ok(_) => return Ok(Some(parent)),
            Err(error) if is_missing(&error) => return Ok(None),
            Err(error) => return Err(error),
        }
    }
    Ok(None)
}

pub fn is_missing(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
    )
}

/// Ids of files, byte for byte. Paths are relative to the worktree, or absolute.
pub async fn hash_files(git: &Git, paths: &[Vec<u8>], write: bool) -> Result<Vec<String>> {
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    let mut list = Vec::new();
    for path in paths {
        quote(path, &mut list);
        list.push(b'\n');
    }
    let command = if write {
        git.write("hash-object").arg("-w")
    } else {
        git.read("hash-object")
    };
    let output = command
        .args(["--no-filters", "--stdin-paths"])
        .stdin(list)
        .run()
        .await?
        .text();
    let oids: Vec<String> = output.lines().map(str::to_owned).collect();
    if oids.len() != paths.len() {
        return Err(GitError::parse("object ids", "wrong number of ids"));
    }
    Ok(oids)
}

/// Quotes a path as git does. There is no other way to pass one that contains a line break.
fn quote(path: &[u8], quoted: &mut Vec<u8>) {
    quoted.push(b'"');
    for byte in path {
        match byte {
            b'"' | b'\\' => quoted.extend_from_slice(&[b'\\', *byte]),
            b' '..=b'~' => quoted.push(*byte),
            _ => quoted.extend_from_slice(format!("\\{byte:03o}").as_bytes()),
        }
    }
    quoted.push(b'"');
}

fn native_bytes(path: &Path) -> Vec<u8> {
    path.as_os_str().as_encoded_bytes().to_vec()
}

fn utf8(bytes: Vec<u8>, what: &str) -> Result<String> {
    String::from_utf8(bytes).map_err(|error| {
        GitError::new(
            GitErrorKind::Unsupported,
            format!(
                "{what} is not valid UTF-8: {}",
                text::lossy(error.as_bytes())
            ),
        )
    })
}

/// Deletes the temporary directories left by a crash.
pub fn remove_old_temporaries(git_dir: &Path, limit: SystemTime) {
    for entry in fs::read_dir(git_dir).into_iter().flatten().flatten() {
        let name = entry.file_name();
        let is_ours = name
            .as_encoded_bytes()
            .starts_with(TEMPORARY_PREFIX.as_bytes());
        let modified = entry.metadata().and_then(|data| data.modified());
        if is_ours && modified.is_ok_and(|modified| modified < limit) {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}
