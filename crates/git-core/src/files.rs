//! Files as they are in any revision: tree, content, last change, archive, attributes and ignore
//! rules.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    ffi::OsString,
    fs,
    io::Write as _,
    ops::ControlFlow,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, GitErrorKind, Result},
    parse::{Fields, split_once},
    path::{RepoPath, os_string_from_bytes},
    repo,
    runner::{Cmd, Git, StreamEvent},
    text,
    validate::{Revision, no_nul},
};

/// An absolute path on this computer, chosen by the user: where to save a file, or the directory
/// of a worktree. It cannot be read as an option.
///
/// In TypeScript it is a string, escaped like a [`RepoPath`].
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(try_from = "String", into = "String")]
#[ts(export, type = "string")]
pub struct DiskPath(PathBuf);

impl DiskPath {
    pub fn new(path: impl Into<PathBuf>) -> Result<Self> {
        let path = path.into();
        if !path.is_absolute() || path.as_os_str().as_encoded_bytes().contains(&0) {
            return Err(GitError::invalid(format!(
                "'{}' is not an absolute path",
                path.display()
            )));
        }
        Ok(Self(path))
    }

    /// For paths printed by git.
    pub(crate) fn from_git(bytes: Vec<u8>) -> Result<Self> {
        Ok(Self(os_string_from_bytes(bytes)?.into()))
    }

    pub fn as_path(&self) -> &Path {
        &self.0
    }
}

impl AsRef<std::ffi::OsStr> for DiskPath {
    fn as_ref(&self) -> &std::ffi::OsStr {
        self.0.as_os_str()
    }
}

impl From<DiskPath> for String {
    fn from(path: DiskPath) -> Self {
        text::escape(path.0.as_os_str().as_encoded_bytes())
    }
}

impl TryFrom<String> for DiskPath {
    type Error = GitError;
    fn try_from(path: String) -> Result<Self> {
        Self::new(os_string_from_bytes(text::unescape(&path)?)?)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum TreeEntryKind {
    Directory,
    File,
    Executable,
    Symlink,
    Submodule,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TreeEntry {
    /// The last component of the path, escaped like a path.
    pub name: String,
    pub path: RepoPath,
    pub kind: TreeEntryKind,
    pub mode: String,
    pub oid: String,
    /// `None` for directories and submodules.
    pub size: Option<u64>,
}

/// The entries of one directory (the root if `None`) in a revision: directories and submodules
/// first, then by name. The UI asks for the content of a folder when it is opened.
pub async fn tree(
    git: &Git,
    revision: &Revision,
    directory: Option<&RepoPath>,
) -> Result<Vec<TreeEntry>> {
    let commit = repo::resolve(git, revision).await?;
    let mut object = OsString::from(&commit);
    let mut prefix = Vec::new();
    match directory {
        Some(directory) => {
            let bytes = directory.as_bytes();
            let bytes = bytes.strip_suffix(b"/").unwrap_or(bytes);
            prefix = [bytes, b"/"].concat();
            object.push(":");
            object.push(os_string_from_bytes(bytes.to_vec())?);
        }
        None => object.push("^{tree}"),
    }
    let output = git
        .read("ls-tree")
        .args(["-z", "--long"])
        .rev(object)
        .run()
        .await?;
    let mut entries = output
        .nul_fields()
        .map(|record| {
            let unexpected = || GitError::parse("a directory", record.escape_ascii());
            // `<mode> <type> <id> <size>\t<name>`
            let (info, name) = split_once(record, b'\t').ok_or_else(unexpected)?;
            let info = std::str::from_utf8(info).map_err(|_| unexpected())?;
            let words: Vec<&str> = info.split_whitespace().collect();
            let [mode, _, oid, size] = words[..] else {
                return Err(unexpected());
            };
            Ok(TreeEntry {
                name: text::escape(name),
                path: RepoPath::from_git([prefix.as_slice(), name].concat()),
                kind: match mode {
                    "040000" => TreeEntryKind::Directory,
                    "100755" => TreeEntryKind::Executable,
                    "120000" => TreeEntryKind::Symlink,
                    "160000" => TreeEntryKind::Submodule,
                    _ => TreeEntryKind::File,
                },
                mode: mode.to_owned(),
                oid: oid.to_owned(),
                size: size.parse().ok(),
            })
        })
        .collect::<Result<Vec<_>>>()?;
    sort(&mut entries);
    Ok(entries)
}

/// Directories and submodules first, then by name.
fn sort(entries: &mut [TreeEntry]) {
    let rank = |kind| match kind {
        TreeEntryKind::Directory | TreeEntryKind::Submodule => 0,
        _ => 1,
    };
    entries
        .sort_by(|a, b| (rank(a.kind), a.path.as_bytes()).cmp(&(rank(b.kind), b.path.as_bytes())));
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum BlobData {
    Text {
        text: String,
        /// Some bytes were not valid UTF-8 and are replaced.
        lossy: bool,
    },
    Binary {
        base64: String,
    },
    /// Larger than the limit.
    TooLarge,
}

/// The content of one version of a file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BlobContent {
    /// `None` for a file of the worktree.
    pub oid: Option<String>,
    pub size: u64,
    /// Guessed from the first bytes, then from the extension.
    pub mime: String,
    /// The content is a pointer to a file stored by LFS.
    pub is_lfs_pointer: bool,
    pub data: BlobData,
}

/// Limit of [`read`] and of [`crate::diff::sides`] when none is given.
pub const DEFAULT_MAX_BYTES: u32 = 5 * 1024 * 1024;

/// Reads a file as stored in a revision, without applying any filter.
pub async fn read(
    git: &Git,
    revision: &Revision,
    path: &RepoPath,
    max_bytes: Option<u32>,
) -> Result<BlobContent> {
    let oid = blob_id(git, revision, path).await?;
    read_blob(git, &oid, path, max_bytes.unwrap_or(DEFAULT_MAX_BYTES)).await
}

/// Reads a file as it is on disk. A link is not followed: its content is its target, as git stores
/// it. Also shows what `git status` hides, such as the changes of an `assume-unchanged` file.
pub async fn read_worktree(
    git: &Git,
    path: &RepoPath,
    max_bytes: Option<u32>,
) -> Result<BlobContent> {
    crate::diff::worktree_file(git, path, max_bytes.unwrap_or(DEFAULT_MAX_BYTES))?.ok_or_else(
        || {
            GitError::new(
                GitErrorKind::PathNotFound,
                format!("'{}' is not a file of the worktree", path.display()),
            )
        },
    )
}

/// The entries of one directory of the worktree, in the order of [`tree`]: tracked files that are
/// on disk and new files that are not ignored. `oid` is what the index holds, empty for a new file.
pub async fn worktree_tree(git: &Git, directory: Option<&RepoPath>) -> Result<Vec<TreeEntry>> {
    let mut prefix = Vec::new();
    if let Some(directory) = directory {
        let bytes = directory.as_bytes();
        prefix = [bytes.strip_suffix(b"/").unwrap_or(bytes), b"/"].concat();
        inside_worktree(git, directory)?;
    }
    let spec = directory.into_iter().collect::<Vec<_>>();
    let limited = |cmd: Cmd| match spec.is_empty() {
        true => cmd,
        false => cmd.paths(spec.iter().copied()),
    };
    let tracked = limited(git.read("ls-files").args(["-z", "--stage"]))
        .run()
        .await?;
    let new = limited(
        git.read("ls-files")
            .args(["-z", "--others", "--exclude-standard"]),
    )
    .run()
    .await?;

    // `<mode> <id> <stage>\t<path>`, or only the path of a new file.
    let tracked = tracked.nul_fields().map(|record| {
        let (info, path) = split_once(record, b'\t')
            .ok_or_else(|| GitError::parse("the index", record.escape_ascii()))?;
        let info = text::lossy(info);
        let mut words = info.split(' ');
        let mode = words.next().unwrap_or_default().to_owned();
        Ok((path, mode, words.next().unwrap_or_default().to_owned()))
    });
    let new = new
        .nul_fields()
        .map(|path| Ok::<_, GitError>((path, String::new(), String::new())));

    let mut entries = BTreeMap::new();
    for item in tracked.chain(new) {
        let (path, mode, oid) = item?;
        let Some(rest) = path.strip_prefix(prefix.as_slice()) else {
            continue;
        };
        let (name, nested) = match split_once(rest, b'/') {
            Some((name, _)) => (name, true),
            None => (rest, false),
        };
        if name.is_empty() || entries.contains_key(name) {
            continue;
        }
        let path = RepoPath::from_git([prefix.as_slice(), name].concat());
        // Deleted, or left out by a sparse checkout.
        let Ok(metadata) = path.under(git.cwd())?.symlink_metadata() else {
            continue;
        };
        let (kind, mode, size) = if metadata.is_symlink() {
            (TreeEntryKind::Symlink, "120000", Some(metadata.len()))
        } else if metadata.is_dir() {
            // A nested repository that git does not track is listed with a final slash.
            match mode == "160000" || (nested && rest.len() == name.len() + 1) {
                true => (TreeEntryKind::Submodule, "160000", None),
                false => (TreeEntryKind::Directory, "040000", None),
            }
        } else if is_executable(&metadata, &mode) {
            (TreeEntryKind::Executable, "100755", Some(metadata.len()))
        } else {
            (TreeEntryKind::File, "100644", Some(metadata.len()))
        };
        let entry = TreeEntry {
            name: text::escape(name),
            path,
            kind,
            mode: mode.to_owned(),
            oid: match kind {
                TreeEntryKind::Directory => String::new(),
                _ => oid,
            },
            size,
        };
        entries.insert(name.to_vec(), entry);
    }
    let mut entries: Vec<TreeEntry> = entries.into_values().collect();
    sort(&mut entries);
    Ok(entries)
}

/// A directory asked for must not lead outside through a link.
fn inside_worktree(git: &Git, directory: &RepoPath) -> Result<()> {
    let full = directory.under(git.cwd())?;
    let missing = || {
        GitError::new(
            GitErrorKind::PathNotFound,
            format!(
                "'{}' is not a directory of the worktree",
                directory.display()
            ),
        )
    };
    let real = full.canonicalize().map_err(|_| missing())?;
    if !real.is_dir() || !real.starts_with(git.cwd().canonicalize()?) {
        return Err(missing());
    }
    Ok(())
}

#[cfg(unix)]
fn is_executable(metadata: &fs::Metadata, _mode: &str) -> bool {
    use std::os::unix::fs::PermissionsExt as _;
    metadata.permissions().mode() & 0o100 != 0
}

/// Windows has no such permission: what the index says.
#[cfg(not(unix))]
fn is_executable(_metadata: &fs::Metadata, mode: &str) -> bool {
    mode == "100755"
}

/// All the files of a revision, or of the worktree.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FileList {
    pub paths: Vec<RepoPath>,
    /// There are more files than were returned.
    pub truncated: bool,
}

const MAX_LISTED: usize = 50_000;

/// The path of every file of a revision, or of the worktree if `None`, to find one by its name.
pub async fn list(git: &Git, revision: Option<&Revision>) -> Result<FileList> {
    let mut deleted = HashSet::new();
    let output = match revision {
        Some(revision) => {
            let commit = repo::resolve(git, revision).await?;
            git.read("ls-tree")
                .args(["-r", "-z", "--name-only"])
                .rev(commit)
                .run()
                .await?
        }
        None => {
            let gone = git.read("ls-files").args(["-z", "--deleted"]).run().await?;
            deleted.extend(gone.nul_fields().map(<[u8]>::to_vec));
            git.read("ls-files")
                .args(["-z", "--cached", "--others", "--exclude-standard"])
                .run()
                .await?
        }
    };
    let mut list = FileList::default();
    let mut previous: &[u8] = b"";
    for path in output.nul_fields() {
        // A file in conflict is listed once by side.
        if path == previous || deleted.contains(path) {
            continue;
        }
        previous = path;
        if list.paths.len() == MAX_LISTED {
            list.truncated = true;
            break;
        }
        list.paths.push(RepoPath::from_git(path));
    }
    Ok(list)
}

/// The id of the file at `path` in a revision.
async fn blob_id(git: &Git, revision: &Revision, path: &RepoPath) -> Result<String> {
    let commit = repo::resolve(git, revision).await?;
    let mut object = OsString::from(format!("{commit}:"));
    object.push(path.to_os_string()?);
    let output = git
        .read("rev-parse")
        .args(["--verify", "--quiet"])
        .rev(object)
        .output()
        .await?;
    if !output.success() {
        return Err(GitError::new(
            GitErrorKind::PathNotFound,
            format!("'{}' does not exist in '{revision}'", path.display()),
        ));
    }
    Ok(output.text())
}

/// Reads a blob by id. `path` only serves to guess its type.
pub(crate) async fn read_blob(
    git: &Git,
    oid: &str,
    path: &RepoPath,
    max_bytes: u32,
) -> Result<BlobContent> {
    let size = git.read("cat-file").arg("-s").rev(oid).run().await?.text();
    let size: u64 = size
        .parse()
        .map_err(|_| GitError::parse("the size of a file", size))?;
    if size > u64::from(max_bytes) {
        return Ok(BlobContent {
            oid: Some(oid.to_owned()),
            size,
            mime: mime_type(&[], path),
            is_lfs_pointer: false,
            data: BlobData::TooLarge,
        });
    }
    let bytes = git
        .read("cat-file")
        .arg("blob")
        .rev(oid)
        .run()
        .await?
        .stdout;
    Ok(content(Some(oid.to_owned()), &bytes, path))
}

/// Describes bytes already read.
pub(crate) fn content(oid: Option<String>, bytes: &[u8], path: &RepoPath) -> BlobContent {
    let is_binary = bytes.iter().take(8000).any(|byte| *byte == 0);
    let mime = mime_type(bytes, path);
    // SVG is text that is displayed as an image: the UI decides from `mime`.
    let data = if is_binary || (mime.starts_with("image/") && mime != "image/svg+xml") {
        BlobData::Binary {
            base64: base64(bytes),
        }
    } else {
        BlobData::Text {
            lossy: std::str::from_utf8(bytes).is_err(),
            text: text::lossy(bytes),
        }
    };
    BlobContent {
        oid,
        size: bytes.len() as u64,
        mime,
        is_lfs_pointer: bytes.len() < 1024
            && bytes.starts_with(b"version https://git-lfs.github.com/spec/"),
        data,
    }
}

fn mime_type(bytes: &[u8], path: &RepoPath) -> String {
    let magic: [(&[u8], &str); 7] = [
        (b"\x89PNG\r\n\x1a\n", "image/png"),
        (b"\xff\xd8\xff", "image/jpeg"),
        (b"GIF87a", "image/gif"),
        (b"GIF89a", "image/gif"),
        (b"%PDF-", "application/pdf"),
        (b"PK\x03\x04", "application/zip"),
        (b"\0\0\x01\0", "image/x-icon"),
    ];
    if let Some((_, mime)) = magic.iter().find(|(start, _)| bytes.starts_with(start)) {
        return (*mime).to_owned();
    }
    if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        return "image/webp".to_owned();
    }
    let name = text::lossy(path.as_bytes()).to_lowercase();
    let extension = name.rsplit_once('.').map_or("", |(_, extension)| extension);
    match extension {
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        "pdf" => "application/pdf",
        _ if bytes.iter().take(8000).any(|byte| *byte == 0) => "application/octet-stream",
        _ => "text/plain",
    }
    .to_owned()
}

fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let mut group = [0; 4];
        group[1..1 + chunk.len()].copy_from_slice(chunk);
        let value = u32::from_be_bytes(group);
        for index in 0..4 {
            if index <= chunk.len() {
                let six = (value >> (18 - 6 * index)) & 63;
                out.push(char::from(ALPHABET[six as usize]));
            } else {
                out.push('=');
            }
        }
    }
    out
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct SaveOptions {
    /// Converts the content as a checkout would: line endings, LFS. This runs the filter commands
    /// of the **user's configuration** that the repository's attributes select.
    #[ts(as = "Option<_>", optional)]
    pub filters: bool,
    #[ts(as = "Option<_>", optional)]
    pub overwrite: bool,
}

/// Writes a file as it is in a revision to `destination`. A symbolic link is saved as a file
/// holding its target. **Destructive** with `overwrite`, outside the reach of restore points.
pub async fn save(
    git: &Git,
    revision: &Revision,
    path: &RepoPath,
    destination: &DiskPath,
    options: &SaveOptions,
) -> Result<()> {
    let oid = blob_id(git, revision, path).await?;
    let mut cmd = git.read("cat-file");
    cmd = if options.filters {
        let mut option = OsString::from("--path=");
        option.push(path.to_os_string()?);
        cmd.arg("--filters").arg(option)
    } else {
        cmd.arg("blob")
    };
    let bytes = cmd.rev(oid).run().await?.stdout;
    let mut open = fs::OpenOptions::new();
    open.write(true);
    if options.overwrite {
        open.create(true).truncate(true);
    } else {
        open.create_new(true);
    }
    let mut file = open
        .open(destination.as_path())
        .map_err(|error| exists_error(error, destination))?;
    file.write_all(&bytes)?;
    Ok(())
}

fn exists_error(error: std::io::Error, path: &DiskPath) -> GitError {
    if error.kind() == std::io::ErrorKind::AlreadyExists {
        GitError::new(
            GitErrorKind::AlreadyExists,
            format!("'{}' already exists", path.as_path().display()),
        )
    } else {
        error.into()
    }
}

/// The last commit that changed an entry of a directory.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LastChange {
    pub path: RepoPath,
    pub oid: String,
    pub author_name: String,
    /// Commit date, in seconds since the Unix epoch.
    pub time: i64,
    pub subject: String,
}

/// The last change of each entry of [`tree`]. Reads the history until all are found, so it can be
/// long for an old file: ask after displaying the tree, with a cancellable handle.
pub async fn last_changes(
    git: &Git,
    revision: &Revision,
    directory: Option<&RepoPath>,
) -> Result<Vec<LastChange>> {
    let mut wanted: HashSet<RepoPath> = tree(git, revision, directory)
        .await?
        .into_iter()
        .map(|entry| entry.path)
        .collect();
    if wanted.is_empty() {
        return Ok(Vec::new());
    }
    let prefix = directory.map(|directory| {
        let bytes = directory.as_bytes();
        [bytes.strip_suffix(b"/").unwrap_or(bytes), b"/"].concat()
    });
    let mut cmd = git
        .read("log")
        .config("log.showRoot", "true")
        .args([
            "-z",
            "--no-renames",
            "--no-relative",
            "--name-only",
            "--ignore-submodules=none",
            // Files a merge changed compared with all its parents: conflict resolutions.
            "--diff-merges=combined",
            "--format=%x01%H%x00%aN%x00%ct%x00%s",
        ])
        .rev(revision.peeled());
    cmd = match directory {
        Some(directory) => cmd.paths([directory]),
        None => cmd.paths([]),
    };

    let mut found = Vec::new();
    let mut header: Vec<Vec<u8>> = Vec::new();
    let mut in_header = false;
    cmd.stream(0, |event| {
        let StreamEvent::Stdout(record) = event else {
            return ControlFlow::Continue(());
        };
        if let Some(oid) = record.strip_prefix(b"\x01") {
            header = vec![oid.to_vec()];
            in_header = true;
        } else if in_header {
            header.push(record.to_vec());
            in_header = header.len() < 4;
        } else {
            let name = record.strip_prefix(b"\n").unwrap_or(record);
            let start = match &prefix {
                Some(prefix) if name.starts_with(prefix) => prefix.len(),
                Some(_) => return ControlFlow::Continue(()),
                None => 0,
            };
            let end = name[start..]
                .iter()
                .position(|byte| *byte == b'/')
                .map_or(name.len(), |slash| start + slash);
            let entry = RepoPath::from_git(&name[..end]);
            if let (Some(path), [oid, author, time, subject]) = (wanted.take(&entry), &header[..]) {
                found.push(LastChange {
                    path,
                    oid: text::lossy(oid),
                    author_name: text::lossy(author),
                    time: text::lossy(time).parse().unwrap_or(0),
                    subject: text::lossy(subject),
                });
            }
            if wanted.is_empty() {
                return ControlFlow::Break(());
            }
        }
        ControlFlow::Continue(())
    })
    .await?;
    found.sort_by(|a, b| a.path.as_bytes().cmp(b.path.as_bytes()));
    Ok(found)
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ArchiveFormat {
    #[default]
    Zip,
    Tar,
    TarGz,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct ArchiveOptions {
    #[ts(as = "Option<_>", optional)]
    pub format: ArchiveFormat,
    /// A directory that everything is put in, inside the archive.
    pub prefix: Option<String>,
    /// Only these files and directories.
    #[ts(as = "Option<_>", optional)]
    pub paths: Vec<RepoPath>,
    #[ts(as = "Option<_>", optional)]
    pub overwrite: bool,
}

/// Writes the files of a revision to an archive, honouring `export-ignore` and `export-subst`.
/// **Destructive** with `overwrite`, outside the reach of restore points. A `tar.gz` is compressed
/// by `tar.tar.gz.command` if the user configured one.
pub async fn archive(
    git: &Git,
    revision: &Revision,
    destination: &DiskPath,
    options: &ArchiveOptions,
) -> Result<()> {
    if !options.overwrite && destination.as_path().symlink_metadata().is_ok() {
        return Err(exists_error(
            std::io::ErrorKind::AlreadyExists.into(),
            destination,
        ));
    }
    let commit = repo::resolve(git, revision).await?;
    let format = match options.format {
        ArchiveFormat::Zip => "zip",
        ArchiveFormat::Tar => "tar",
        ArchiveFormat::TarGz => "tar.gz",
    };
    let prefix = match &options.prefix {
        Some(prefix) if !prefix.is_empty() => {
            let prefix = no_nul("the folder name", prefix)?.trim_end_matches('/');
            RepoPath::new(prefix.as_bytes())?;
            Some(format!("{prefix}/"))
        }
        _ => None,
    };
    let mut output = OsString::from("--output=");
    output.push(destination.as_path());
    let mut cmd = git
        .read("archive")
        .arg(format!("--format={format}"))
        .opt("--prefix=", prefix)
        .arg(output)
        // A tree-ish that is a commit gives the archive the date of the commit.
        .rev(commit);
    if !options.paths.is_empty() {
        cmd = cmd.paths(&options.paths);
    }
    cmd.run().await?;
    Ok(())
}

/// One attribute that applies to a file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FileAttribute {
    pub path: RepoPath,
    pub name: String,
    /// `set`, `unset`, or the value.
    pub value: String,
}

/// The attributes of files, from the worktree or from a revision. Files without any are absent.
pub async fn attributes(
    git: &Git,
    paths: &[RepoPath],
    source: Option<&Revision>,
) -> Result<Vec<FileAttribute>> {
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    let mut cmd = git.read("check-attr").args(["-z", "--stdin", "--all"]);
    if let Some(source) = source {
        let commit = repo::resolve(git, source).await?;
        cmd = cmd.arg(format!("--source={commit}"));
    }
    let output = cmd.stdin(nul_list(paths.iter())).run().await?;
    let mut fields = Fields::new("attributes", output.nul_fields());
    let mut attributes = Vec::new();
    while let Some(path) = fields.maybe_next() {
        attributes.push(FileAttribute {
            path: RepoPath::from_git(path),
            name: text::lossy(fields.next()?),
            value: text::lossy(fields.next()?),
        });
    }
    Ok(attributes)
}

/// Why a file is ignored or not.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct IgnoreCheck {
    pub path: RepoPath,
    pub ignored: bool,
    /// The file holding the rule that matched, as git names it. `None` if no rule matched.
    pub source: Option<String>,
    pub line: Option<u32>,
    /// Starts with `!` for a rule that keeps the file.
    pub pattern: Option<String>,
}

/// Which ignore rule applies to each path. A tracked file is never ignored, unless
/// `rules_only` asks what the rules alone say.
pub async fn check_ignore(
    git: &Git,
    paths: &[RepoPath],
    rules_only: bool,
) -> Result<Vec<IgnoreCheck>> {
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    // A leading `:` would be read as pathspec magic.
    let input = paths.iter().flat_map(|path| {
        let dot: &[u8] = if path.as_bytes().starts_with(b":") {
            b"./"
        } else {
            b""
        };
        [dot, path.as_bytes(), b"\0"].concat()
    });
    let output = git
        .read("check-ignore")
        .args(["-z", "--stdin", "--verbose", "--non-matching"])
        .arg_if(rules_only, "--no-index")
        .stdin(input.collect::<Vec<u8>>())
        .ok_codes(&[0, 1]) // 1: nothing is ignored
        .run()
        .await?;
    let mut fields = Fields::new("ignore rules", output.nul_fields());
    let mut by_path = HashMap::new();
    while let Some(source) = fields.maybe_next() {
        let line = text::lossy(fields.next()?);
        let pattern = text::lossy(fields.next()?);
        let path = fields.next()?;
        let path = path.strip_prefix(b"./").unwrap_or(path);
        let pattern = (!pattern.is_empty()).then_some(pattern);
        by_path.insert(
            path.to_vec(),
            IgnoreCheck {
                path: RepoPath::from_git(path),
                ignored: pattern.as_ref().is_some_and(|p| !p.starts_with('!')),
                source: (!source.is_empty()).then(|| text::lossy(source)),
                line: line.parse().ok(),
                pattern,
            },
        );
    }
    Ok(paths
        .iter()
        .filter_map(|path| by_path.get(path.as_bytes()).cloned())
        .collect())
}

fn nul_list<'a>(paths: impl Iterator<Item = &'a RepoPath>) -> Vec<u8> {
    paths
        .flat_map(|path| [path.as_bytes(), b"\0"].concat())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_with_padding() {
        for (input, expected) in [
            (&b""[..], ""),
            (b"f", "Zg=="),
            (b"fo", "Zm8="),
            (b"foo", "Zm9v"),
            (b"\xff\xfe\x00\x01", "//4AAQ=="),
        ] {
            assert_eq!(base64(input), expected);
        }
    }
}
