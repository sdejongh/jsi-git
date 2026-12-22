//! Files in conflict: what each side did, and resolving them.
//!
//! *Ours* is always the commit HEAD is at, and *theirs* the one being merged or applied. During a
//! rebase, ours is therefore the new base with the commits already applied, and theirs is the
//! commit of the user's branch: the UI must name them after what they are.
//!
//! Contents are handled as git stores them, after its filters: line endings and encodings that
//! `.gitattributes` or `core.autocrlf` convert are already converted here. A resolution is stored in
//! the index, and git writes the file from it. So the file gets the right line endings, encoding
//! and mode without this module knowing about them.
//!
//! **Destructive**: every function that resolves or restores overwrites the file, and with it what
//! the user may have edited. The caller takes a restore point first.

mod regions;
mod tools;

use std::{
    collections::HashMap,
    ffi::OsString,
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, GitErrorKind, Result},
    merge::{ExpectedConflict, StrategyOptions, conflict_kind, merge_tree},
    message::read_state,
    outcome::is_rebasing,
    parse::{Fields, split_once},
    path::{RepoPath, argument_batches},
    repo,
    runner::{Git, Output},
    stage,
    status::ConflictKind,
    text,
    validate::Revision,
};
use regions::{Conflict, Region, push_block, restore_line_endings};

pub use tools::{
    MergeTool, MergeToolName, MergeTools, RerereStatus, forget_resolutions, merge_tools,
    rerere_status, run_merge_tool, set_rerere_enabled,
};

/// Larger versions are not read as text.
const MAX_TEXT: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ConflictEntryKind {
    File,
    ExecutableFile,
    Symlink,
    Submodule,
}

/// One of the versions of a file in conflict.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ConflictVersion {
    pub kind: ConflictEntryKind,
    /// The id of its content, or of the commit of a submodule.
    pub oid: String,
}

impl ConflictVersion {
    fn new(mode: &[u8], oid: &[u8]) -> Self {
        Self {
            kind: match mode {
                b"100755" => ConflictEntryKind::ExecutableFile,
                b"120000" => ConflictEntryKind::Symlink,
                b"160000" => ConflictEntryKind::Submodule,
                _ => ConflictEntryKind::File,
            },
            oid: text::lossy(oid),
        }
    }

    fn mode(&self) -> &'static str {
        match self.kind {
            ConflictEntryKind::File => "100644",
            ConflictEntryKind::ExecutableFile => "100755",
            ConflictEntryKind::Symlink => "120000",
            ConflictEntryKind::Submodule => "160000",
        }
    }

    fn is_file(&self) -> bool {
        matches!(
            self.kind,
            ConflictEntryKind::File | ConflictEntryKind::ExecutableFile
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ConflictedFile {
    pub path: RepoPath,
    pub kind: ConflictKind,
    /// The word of git for the situation, such as `content`, `rename/rename`, `rename/delete`,
    /// `file/directory`, `distinct types` or `submodule`. Only known during a merge, rebase,
    /// cherry-pick or revert.
    pub cause: Option<String>,
    /// The other files of the same conflict, such as the previous and the other new name of a file
    /// that both sides renamed. Each one is resolved on its own.
    pub related: Vec<RepoPath>,
    /// The version of the common ancestor.
    pub base: Option<ConflictVersion>,
    pub ours: Option<ConflictVersion>,
    pub theirs: Option<ConflictVersion>,
}

/// The files in conflict, in the order of the index.
pub async fn list(git: &Git) -> Result<Vec<ConflictedFile>> {
    let mut files = entries(git, &[]).await?;
    if files.is_empty() {
        return Ok(files);
    }
    // More detail, if it can be had.
    let causes = causes(git).await.unwrap_or_default();
    let mut causes: HashMap<RepoPath, ExpectedConflict> = causes
        .into_iter()
        .map(|conflict| (conflict.path.clone(), conflict))
        .collect();
    for file in &mut files {
        if let Some(found) = causes.remove(&file.path) {
            file.cause = found.cause;
            file.related = found.related;
        }
    }
    Ok(files)
}

/// Only the paths of the files in conflict.
pub(crate) async fn paths(git: &Git) -> Result<Vec<RepoPath>> {
    let files = entries(git, &[]).await?;
    Ok(files.into_iter().map(|file| file.path).collect())
}

/// Reads the conflicts from the index, for some paths, or all if there are none.
async fn entries(git: &Git, paths: &[RepoPath]) -> Result<Vec<ConflictedFile>> {
    let mut files = Vec::new();
    if paths.is_empty() {
        let output = ls_unmerged(git).run().await?;
        parse_entries(&output, &mut files)?;
    }
    for batch in argument_batches(paths) {
        let output = ls_unmerged(git).paths(batch).run().await?;
        parse_entries(&output, &mut files)?;
    }
    Ok(files)
}

fn ls_unmerged(git: &Git) -> crate::runner::Cmd {
    git.read("ls-files").args(["--unmerged", "-z"])
}

/// Parses `<mode> <id> <stage>\t<path>` records.
fn parse_entries(output: &Output, files: &mut Vec<ConflictedFile>) -> Result<()> {
    const WHAT: &str = "the conflicts";
    for record in output.nul_fields() {
        let (info, path) = split_once(record, b'\t')
            .ok_or_else(|| GitError::parse(WHAT, record.escape_ascii()))?;
        let mut fields = Fields::new(WHAT, info.split(|byte| *byte == b' '));
        let version = ConflictVersion::new(fields.next()?, fields.next()?);
        let stage = fields.next()?;
        if files.last().is_none_or(|file| file.path.as_bytes() != path) {
            files.push(ConflictedFile {
                path: RepoPath::from_git(path),
                kind: ConflictKind::BothModified,
                cause: None,
                related: Vec::new(),
                base: None,
                ours: None,
                theirs: None,
            });
        }
        let Some(file) = files.last_mut() else {
            continue;
        };
        match stage {
            b"1" => file.base = Some(version),
            b"2" => file.ours = Some(version),
            b"3" => file.theirs = Some(version),
            _ => return Err(GitError::parse(WHAT, record.escape_ascii())),
        }
        file.kind = conflict_kind(
            file.base.is_some(),
            file.ours.is_some(),
            file.theirs.is_some(),
        );
    }
    Ok(())
}

/// Merges again, in memory, to know why the files are in conflict.
async fn causes(git: &Git) -> Result<Vec<ExpectedConflict>> {
    let git_dir = repo::git_dir(git).await?;
    let resolve = async |name: &str| repo::try_resolve(git, &Revision::new(name)?).await;
    let (theirs, base) = if let Some(heads) = read_state(&git_dir, "MERGE_HEAD") {
        (heads.trim().to_owned(), None)
    } else if let Some(commit) = resolve("REVERT_HEAD").await? {
        let Some(parent) = resolve(&format!("{commit}^")).await? else {
            return Ok(Vec::new());
        };
        (parent, Some(commit))
    } else {
        let mut commit = resolve("CHERRY_PICK_HEAD").await?;
        if commit.is_none() && is_rebasing(&git_dir) {
            commit = resolve("REBASE_HEAD").await?;
        }
        let Some(commit) = commit else {
            return Ok(Vec::new());
        };
        let Some(parent) = resolve(&format!("{commit}^")).await? else {
            return Ok(Vec::new());
        };
        (commit, Some(parent))
    };
    if theirs.contains('\n') {
        return Ok(Vec::new()); // An octopus merge
    }
    let merged = merge_tree(
        git,
        "HEAD",
        &theirs,
        base.as_deref(),
        &StrategyOptions::default(),
    )
    .await?;
    Ok(merged.conflicts)
}

/// How bytes become characters.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum TextEncoding {
    Utf8,
    /// At least one version is not valid UTF-8. Each byte is shown as the Latin-1 character with
    /// this number, which is exact in any encoding when nothing but these characters is typed.
    Latin1,
}

/// A piece of a file with conflicts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum ConflictRegion {
    /// Merged by git, or already resolved.
    Text { text: String },
    Conflict {
        ours: String,
        /// `None` if it could not be found.
        base: Option<String>,
        theirs: String,
        /// The name git gave to the side in the file, such as `HEAD`.
        ours_label: String,
        theirs_label: String,
    },
}

/// The versions of a file in conflict, as text if they are.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum ConflictContent {
    /// Line endings are those of the repository, `\r\n` included.
    Text {
        base: Option<String>,
        ours: Option<String>,
        theirs: Option<String>,
        /// The current content of the file, with its conflict markers. `None` if it was deleted.
        worktree: Option<String>,
        /// The same, cut at the conflicts that remain in it. If there are none left, the user
        /// probably resolved them with another program: [`mark_resolved`] is enough.
        regions: Vec<ConflictRegion>,
        encoding: TextEncoding,
    },
    /// Not text, or converted by Git LFS. Choose a side, or [`mark_resolved`] another version.
    Binary,
    /// Each version is the target of a symbolic link, or a mix of kinds. Choose a side.
    Symlink {
        base: Option<String>,
        ours: Option<String>,
        theirs: Option<String>,
    },
    /// The versions are commits. Choose a side, or check out another commit in the submodule and
    /// use [`mark_resolved`].
    Submodule,
    TooLarge,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ConflictDetail {
    pub file: ConflictedFile,
    pub content: ConflictContent,
    /// Give it back when resolving: if the file changed since, nothing is done and the error is
    /// [`StaleDiff`](crate::GitErrorKind::StaleDiff).
    pub fingerprint: String,
}

/// Reads the versions of a file in conflict, and its conflicts one by one.
pub async fn read(git: &Git, path: &RepoPath) -> Result<ConflictDetail> {
    let loaded = Loaded::read(git, path).await?;
    let content = match &loaded.content {
        LoadedContent::Text(content) => ConflictContent::Text {
            base: content.base.clone(),
            ours: content.ours.clone(),
            theirs: content.theirs.clone(),
            worktree: content.worktree.clone(),
            regions: content
                .regions
                .iter()
                .map(|region| match region {
                    Region::Text(text) => ConflictRegion::Text { text: text.clone() },
                    Region::Conflict(conflict) => ConflictRegion::Conflict {
                        ours: conflict.ours.clone(),
                        base: conflict.base.clone(),
                        theirs: conflict.theirs.clone(),
                        ours_label: conflict.ours_label.clone(),
                        theirs_label: conflict.theirs_label.clone(),
                    },
                })
                .collect(),
            encoding: content.encoding,
        },
        LoadedContent::Other(content) => content.clone(),
    };
    // The detail by path only: the whole list is for `list`.
    let file = list(git)
        .await?
        .into_iter()
        .find(|file| file.path == *path)
        .unwrap_or(loaded.file);
    Ok(ConflictDetail {
        file,
        content,
        fingerprint: loaded.fingerprint,
    })
}

/// A version of a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ConflictSide {
    Base,
    Ours,
    Theirs,
}

impl ConflictedFile {
    fn version(&self, side: ConflictSide) -> Option<&ConflictVersion> {
        match side {
            ConflictSide::Base => self.base.as_ref(),
            ConflictSide::Ours => self.ours.as_ref(),
            ConflictSide::Theirs => self.theirs.as_ref(),
        }
    }
}

/// The content of a version as it would be in the worktree, to preview an image or save a copy.
/// `None` if the file does not exist on this side.
pub async fn read_version(
    git: &Git,
    path: &RepoPath,
    side: ConflictSide,
) -> Result<Option<Vec<u8>>> {
    let file = entry(git, path).await?;
    match file.version(side) {
        Some(version) if version.is_file() => smudged(git, path, &version.oid).await.map(Some),
        Some(_) => Err(GitError::new(
            GitErrorKind::Unsupported,
            format!("'{}' is not a regular file", path.display()),
        )),
        None => Ok(None),
    }
}

async fn entry(git: &Git, path: &RepoPath) -> Result<ConflictedFile> {
    entries(git, std::slice::from_ref(path))
        .await?
        .into_iter()
        .find(|file| file.path == *path)
        .ok_or_else(|| not_in_conflict(path))
}

fn not_in_conflict(path: &RepoPath) -> GitError {
    GitError::invalid(format!("'{}' is not in conflict", path.display()))
}

/// Converts a content of the repository to that of the worktree.
async fn smudged(git: &Git, path: &RepoPath, oid: &str) -> Result<Vec<u8>> {
    let output = git
        .read("cat-file")
        .args(["--filters".into(), with_path("--path=", path)?])
        .arg(oid)
        .run()
        .await?;
    Ok(output.stdout)
}

fn with_path(option: &str, path: &RepoPath) -> Result<OsString> {
    let mut argument = OsString::from(option);
    argument.push(path.to_os_string()?);
    Ok(argument)
}

/// A file in conflict with everything needed to resolve it.
struct Loaded {
    file: ConflictedFile,
    content: LoadedContent,
    fingerprint: String,
}

enum LoadedContent {
    Text(TextContent),
    Other(ConflictContent),
}

struct TextContent {
    base: Option<String>,
    ours: Option<String>,
    theirs: Option<String>,
    worktree: Option<String>,
    regions: Vec<Region>,
    encoding: TextEncoding,
}

impl Loaded {
    async fn read(git: &Git, path: &RepoPath) -> Result<Self> {
        let file = entry(git, path).await?;
        let versions = || [&file.base, &file.ours, &file.theirs].into_iter().flatten();

        let mut hasher = DefaultHasher::new();
        for version in [&file.base, &file.ours, &file.theirs] {
            version
                .as_ref()
                .map(|version| (version.mode(), &version.oid))
                .hash(&mut hasher);
        }
        let mut raw = None;
        let content = if versions().any(|v| v.kind == ConflictEntryKind::Submodule) {
            LoadedContent::Other(ConflictContent::Submodule)
        } else if versions().any(|v| v.kind == ConflictEntryKind::Symlink) {
            let target = async |version: &Option<ConflictVersion>| match version {
                Some(version) => blob(git, &version.oid)
                    .await
                    .map(|target| Some(text::lossy(&target.stdout))),
                None => Ok::<_, GitError>(None),
            };
            LoadedContent::Other(ConflictContent::Symlink {
                base: target(&file.base).await?,
                ours: target(&file.ours).await?,
                theirs: target(&file.theirs).await?,
            })
        } else {
            raw = read_worktree(git, path)?;
            read_text(git, &file, raw.as_deref()).await?
        };
        raw.hash(&mut hasher);
        Ok(Self {
            file,
            content,
            fingerprint: format!("{:016x}", hasher.finish()),
        })
    }

    /// Reads the file again to resolve it, making sure that the user knows what is there.
    async fn read_known(
        git: &Git,
        path: &RepoPath,
        fingerprint: &str,
    ) -> Result<(Self, TextContent)> {
        let mut loaded = Self::read(git, path).await?;
        if loaded.fingerprint != fingerprint {
            return Err(GitError::new(
                GitErrorKind::StaleDiff,
                format!("'{}' changed since it was displayed", path.display()),
            ));
        }
        let content = std::mem::replace(
            &mut loaded.content,
            LoadedContent::Other(ConflictContent::Binary),
        );
        match content {
            LoadedContent::Text(content) => Ok((loaded, content)),
            LoadedContent::Other(_) => Err(GitError::new(
                GitErrorKind::Unsupported,
                format!("'{}' is not text that can be merged", path.display()),
            )),
        }
    }

    /// The mode of the resolved file: the one that changed, or ours if both did.
    fn merged_mode(&self) -> &'static str {
        let mode = |version: &Option<ConflictVersion>| version.as_ref().map(ConflictVersion::mode);
        let (base, ours, theirs) = (
            mode(&self.file.base),
            mode(&self.file.ours),
            mode(&self.file.theirs),
        );
        match (ours, theirs) {
            (Some(ours), Some(theirs)) if Some(ours) == base => theirs,
            (Some(ours), _) => ours,
            (None, theirs) => theirs.or(base).unwrap_or("100644"),
        }
    }
}

/// The bytes of the file. `None` if there is no regular file.
fn read_worktree(git: &Git, path: &RepoPath) -> Result<Option<Vec<u8>>> {
    let path = path.under(git.cwd())?;
    if !path.symlink_metadata().is_ok_and(|data| data.is_file()) {
        return Ok(None);
    }
    Ok(Some(fs::read(path)?))
}

async fn blob(git: &Git, oid: &str) -> Result<Output> {
    git.read("cat-file")
        .args(["blob", oid])
        .max_stdout(MAX_TEXT)
        .run()
        .await
}

async fn read_text(git: &Git, file: &ConflictedFile, raw: Option<&[u8]>) -> Result<LoadedContent> {
    let other = |content| Ok(LoadedContent::Other(content));
    let attributes = Attributes::read(git, &file.path).await?;
    if attributes.is_lfs {
        return other(ConflictContent::Binary);
    }
    if raw.is_some_and(|raw| raw.len() > MAX_TEXT) {
        return other(ConflictContent::TooLarge);
    }
    let mut versions: [Option<Vec<u8>>; 4] = Default::default();
    for (slot, version) in versions
        .iter_mut()
        .zip([&file.base, &file.ours, &file.theirs])
    {
        if let Some(version) = version {
            let output = blob(git, &version.oid).await?;
            if output.truncated {
                return other(ConflictContent::TooLarge);
            }
            *slot = Some(output.stdout);
        }
    }
    if let Some(raw) = raw {
        // As `git add` would store it.
        let id = git
            .read("hash-object")
            .config("core.safecrlf", "false")
            .args([
                "-w".into(),
                "--stdin".into(),
                with_path("--path=", &file.path)?,
            ])
            .stdin(raw)
            .run()
            .await?
            .text();
        versions[3] = Some(blob(git, &id).await?.stdout);
    }
    if versions.iter().flatten().any(|bytes| bytes.contains(&0)) {
        return other(ConflictContent::Binary);
    }

    let is_utf8 = versions
        .iter()
        .flatten()
        .all(|bytes| std::str::from_utf8(bytes).is_ok());
    let encoding = if is_utf8 {
        TextEncoding::Utf8
    } else {
        TextEncoding::Latin1
    };
    let [base, ours, theirs, worktree] =
        versions.map(|bytes| bytes.map(|bytes| decode(&bytes, encoding)));

    let size = attributes.marker_size;
    // The last line of a version may have no line break, but always has one before a marker.
    let contains = |version: &Option<String>, lines: &str| {
        version.as_ref().is_some_and(|text| {
            text.contains(lines) || text.ends_with(lines.trim_end_matches(['\r', '\n']))
        })
    };
    let fits = |left: &str, right: &str| contains(&ours, left) && contains(&theirs, right);
    let mut regions = regions::parse(worktree.as_deref().unwrap_or_default(), size, fits);
    let has_conflicts =
        |regions: &[Region]| regions.iter().any(|r| matches!(r, Region::Conflict(_)));
    if let (Some(ours), Some(theirs)) = (&ours, &theirs) {
        let merged = async || -> Result<Vec<Region>> {
            let base = base.as_deref().unwrap_or_default();
            let contents = [ours, base, theirs].map(|text| encode(text, encoding));
            let merged = merge_texts(git, size, contents.each_ref().map(Vec::as_slice)).await?;
            Ok(regions::parse(&decode(&merged, encoding), size, fits))
        };
        if has_conflicts(&regions) {
            let is_missing_base =
                |r: &Region| matches!(r, Region::Conflict(conflict) if conflict.base.is_none());
            if base.is_some() && regions.iter().any(is_missing_base) {
                find_bases(&mut regions, &merged().await?);
            }
        } else if attributes.has_no_merge && worktree.as_ref() == Some(ours) {
            // Git was told not to merge the content, and left ours without saying so in the file.
            regions = merged().await?;
        }
        restore_missing_newlines(&mut regions, ours, theirs);
    }
    Ok(LoadedContent::Text(TextContent {
        base,
        ours,
        theirs,
        worktree,
        regions,
        encoding,
    }))
}

fn decode(bytes: &[u8], encoding: TextEncoding) -> String {
    match encoding {
        TextEncoding::Utf8 => text::lossy(bytes),
        TextEncoding::Latin1 => bytes.iter().map(|byte| char::from(*byte)).collect(),
    }
}

/// The inverse of [`decode`]. Characters outside of the encoding become `?`: see [`check_encoding`].
fn encode(text: &str, encoding: TextEncoding) -> Vec<u8> {
    match encoding {
        TextEncoding::Utf8 => text.as_bytes().to_vec(),
        TextEncoding::Latin1 => text
            .chars()
            .map(|c| u8::try_from(u32::from(c)).unwrap_or(b'?'))
            .collect(),
    }
}

fn check_encoding(text: &str, encoding: TextEncoding) -> Result<()> {
    if text.contains('\0') {
        return Err(GitError::invalid("the text contains a NUL character"));
    }
    match text.chars().find(|c| u32::from(*c) > 0xff) {
        Some(c) if encoding == TextEncoding::Latin1 => Err(GitError::invalid(format!(
            "this file is not in UTF-8, and cannot contain the character '{c}'"
        ))),
        _ => Ok(()),
    }
}

struct Attributes {
    marker_size: usize,
    is_lfs: bool,
    /// Git does not merge the content itself.
    has_no_merge: bool,
}

impl Attributes {
    async fn read(git: &Git, path: &RepoPath) -> Result<Self> {
        let mut input = path.as_bytes().to_vec();
        input.push(0);
        let output = git
            .read("check-attr")
            .args(["-z", "--stdin", "conflict-marker-size", "filter", "merge"])
            .stdin(input)
            .run()
            .await?;
        let mut found = Self {
            marker_size: 7,
            is_lfs: false,
            has_no_merge: false,
        };
        let mut fields = Fields::new("the attributes", output.nul_fields());
        while fields.maybe_next().is_some() {
            let (name, value) = (fields.next()?, fields.next()?);
            match name {
                b"conflict-marker-size" => {
                    let size = std::str::from_utf8(value).ok().and_then(|v| v.parse().ok());
                    found.marker_size = size.filter(|size| *size > 0).unwrap_or(7);
                }
                b"filter" => found.is_lfs = value == b"lfs",
                _ => found.has_no_merge = !matches!(value, b"unspecified" | b"set" | b"text"),
            }
        }
        Ok(found)
    }
}

/// Merges three contents with git: ours, base, theirs. The result shows the base of conflicts.
async fn merge_texts(git: &Git, marker_size: usize, contents: [&[u8]; 3]) -> Result<Vec<u8>> {
    /// Deleted when dropped.
    struct Temporary(PathBuf);
    impl Drop for Temporary {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    static NEXT: AtomicU64 = AtomicU64::new(0);
    let name = format!(
        "jsi-git-merge-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    );
    let directory = Temporary(repo::git_dir(git).await?.join(name));
    fs::create_dir(&directory.0)?;
    for (name, content) in ["ours", "base", "theirs"].iter().zip(contents) {
        fs::write(directory.0.join(name), content)?;
    }
    let output = git
        .at(&directory.0)
        .read("merge-file")
        .args(["--stdout", "--quiet", "--zdiff3"])
        .arg(format!("--marker-size={marker_size}"))
        .args(["ours", "base", "theirs"])
        // The number of conflicts, up to 127.
        .ok_codes(&(0..=127).collect::<Vec<_>>())
        .run()
        .await?;
    Ok(output.stdout)
}

/// Completes conflicts written without their base with those of another merge of the same file.
fn find_bases(regions: &mut [Region], merged: &[Region]) {
    let mut candidates = merged.iter().filter_map(|region| match region {
        Region::Conflict(conflict) => Some(conflict),
        Region::Text(_) => None,
    });
    for region in regions {
        if let Region::Conflict(conflict) = region
            && conflict.base.is_none()
        {
            let same =
                |found: &&Conflict| found.ours == conflict.ours && found.theirs == conflict.theirs;
            // Both are in the order of the file.
            let mut rest = candidates.clone();
            if let Some(found) = rest.find(same) {
                conflict.base.clone_from(&found.base);
                candidates = rest;
            }
        }
    }
}

/// The end of a file may have no line break, but markers must start on a new line: git adds one,
/// that a resolution must not keep.
fn restore_missing_newlines(regions: &mut [Region], ours: &str, theirs: &str) {
    let Some(Region::Conflict(conflict)) = regions.last_mut() else {
        return;
    };
    for (side, whole) in [(&mut conflict.ours, ours), (&mut conflict.theirs, theirs)] {
        if whole.ends_with('\n') || !side.ends_with('\n') {
            continue;
        }
        let without = side.strip_suffix("\r\n").or(side.strip_suffix('\n'));
        if let Some(without) = without.filter(|without| whole.ends_with(without)) {
            *side = without.to_owned();
        }
    }
}

/// What to do with one conflict of a file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(export)]
pub enum RegionChoice {
    /// Leaves it in conflict.
    Unresolved,
    Ours,
    Theirs,
    Base,
    OursThenTheirs,
    TheirsThenOurs,
    /// Removes the lines of both sides.
    Neither,
    Custom {
        text: String,
    },
}

/// Resolves files by taking one version entirely. If the file does not exist on this side, it is
/// deleted. **Destructive.**
pub async fn resolve_with_side(git: &Git, paths: &[RepoPath], side: ConflictSide) -> Result<()> {
    if paths.is_empty() {
        return Ok(());
    }
    let mut files: HashMap<RepoPath, ConflictedFile> = entries(git, paths)
        .await?
        .into_iter()
        .map(|file| (file.path.clone(), file))
        .collect();
    let mut kept = Vec::new();
    let mut deleted = Vec::new();
    for path in paths {
        let file = files.remove(path).ok_or_else(|| not_in_conflict(path))?;
        match file.version(side) {
            Some(version) => kept.push((path.clone(), version.clone())),
            None => deleted.push(path.clone()),
        }
    }
    // First, because a deleted file can be where a directory must be.
    if !deleted.is_empty() {
        git.write("rm")
            .args(["--quiet", "--force"])
            .paths_from_stdin(&deleted)
            .run()
            .await?;
    }
    let kept: Vec<_> = kept
        .iter()
        .map(|(path, version)| (path, version.mode(), version.oid.as_str()))
        .collect();
    store(git, &kept).await
}

/// Puts contents in the index in place of the conflicts, then writes the files.
async fn store(git: &Git, files: &[(&RepoPath, &str, &str)]) -> Result<()> {
    if files.is_empty() {
        return Ok(());
    }
    let mut index = Vec::new();
    let mut names = Vec::new();
    for (path, mode, oid) in files {
        // Mode 0 removes all versions.
        for info in [
            format!("0 {}\t", "0".repeat(oid.len())),
            format!("{mode} {oid}\t"),
        ] {
            index.extend_from_slice(info.as_bytes());
            index.extend_from_slice(path.as_bytes());
            index.push(0);
        }
        names.extend_from_slice(path.as_bytes());
        names.push(0);
    }
    git.write("update-index")
        .args(["-z", "--index-info"])
        .stdin(index)
        .run()
        .await?;
    git.write("checkout-index")
        .args(["--index", "--force", "-z", "--stdin"])
        .stdin(names)
        .run()
        .await?;
    Ok(())
}

/// Resolves the conflicts of a file one by one, with a choice for each
/// [`ConflictRegion::Conflict`], in order. Returns how many remain: at 0, the file is marked as
/// resolved. **Destructive.**
pub async fn resolve_regions(
    git: &Git,
    path: &RepoPath,
    fingerprint: &str,
    choices: &[RegionChoice],
) -> Result<u32> {
    let (loaded, content) = Loaded::read_known(git, path, fingerprint).await?;
    let mut choices = choices.iter();
    let mut remaining = 0;
    let mut out = String::new();
    let count = |regions: &[Region]| {
        let is_conflict = |region: &&Region| matches!(region, Region::Conflict(_));
        regions.iter().filter(is_conflict).count()
    };
    if count(&content.regions) != choices.len() {
        return Err(GitError::invalid(format!(
            "{} choices were given for {} conflicts",
            choices.len(),
            count(&content.regions)
        )));
    }
    let originals: Vec<&str> = [&content.ours, &content.theirs, &content.base]
        .into_iter()
        .flatten()
        .map(String::as_str)
        .collect();
    for region in &content.regions {
        let conflict = match region {
            Region::Text(text) => {
                push_block(&mut out, text);
                continue;
            }
            Region::Conflict(conflict) => conflict,
        };
        match choices.next().unwrap_or(&RegionChoice::Unresolved) {
            RegionChoice::Unresolved => {
                push_block(&mut out, &conflict.raw);
                remaining += 1;
            }
            RegionChoice::Ours => push_block(&mut out, &conflict.ours),
            RegionChoice::Theirs => push_block(&mut out, &conflict.theirs),
            RegionChoice::Base => {
                let base = conflict.base.as_ref().ok_or_else(|| {
                    GitError::invalid("the original lines of this conflict are not known")
                })?;
                push_block(&mut out, base);
            }
            RegionChoice::OursThenTheirs => {
                push_block(&mut out, &conflict.ours);
                push_block(&mut out, &conflict.theirs);
            }
            RegionChoice::TheirsThenOurs => {
                push_block(&mut out, &conflict.theirs);
                push_block(&mut out, &conflict.ours);
            }
            RegionChoice::Neither => {}
            RegionChoice::Custom { text } => {
                check_encoding(text, content.encoding)?;
                push_block(&mut out, &restore_line_endings(text, &originals));
            }
        }
    }
    write_result(
        git,
        path,
        &encode(&out, content.encoding),
        (remaining == 0).then(|| loaded.merged_mode()),
    )
    .await?;
    Ok(remaining)
}

/// Replaces a file in conflict by a text, edited from [`ConflictContent::Text`]. If the editor
/// converted all line endings to `\n`, the original ones are restored. With `resolved` false, the
/// file is only saved. **Destructive.**
pub async fn resolve_with_text(
    git: &Git,
    path: &RepoPath,
    fingerprint: &str,
    text: &str,
    resolved: bool,
) -> Result<()> {
    let (loaded, content) = Loaded::read_known(git, path, fingerprint).await?;
    check_encoding(text, content.encoding)?;
    let originals: Vec<&str> = [
        &content.ours,
        &content.theirs,
        &content.base,
        &content.worktree,
    ]
    .into_iter()
    .flatten()
    .map(String::as_str)
    .collect();
    let text = restore_line_endings(text, &originals);
    write_result(
        git,
        path,
        &encode(&text, content.encoding),
        resolved.then(|| loaded.merged_mode()),
    )
    .await
}

/// Writes a content of the repository to the worktree. With a mode, also resolves the conflict.
async fn write_result(
    git: &Git,
    path: &RepoPath,
    content: &[u8],
    resolved_mode: Option<&str>,
) -> Result<()> {
    let oid = git
        .write("hash-object")
        .args(["-w", "--stdin"])
        .stdin(content)
        .run()
        .await?
        .text();
    if let Some(mode) = resolved_mode {
        return store(git, &[(path, mode, &oid)]).await;
    }
    let content = smudged(git, path, &oid).await?;
    let file = path.under(git.cwd())?;
    if file.symlink_metadata().is_ok_and(|data| !data.is_file()) {
        return Err(GitError::new(
            GitErrorKind::Unsupported,
            format!("'{}' is not a regular file", path.display()),
        ));
    }
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent)?;
    }
    // Keeps the permissions of an existing file.
    fs::write(file, content)?;
    Ok(())
}

/// Resolves files with their current state in the worktree, or their deletion.
///
/// Unless `allow_markers`, fails with [`UnmergedFiles`](crate::GitErrorKind::UnmergedFiles) and
/// does nothing if a file still contains conflict markers.
pub async fn mark_resolved(git: &Git, paths: &[RepoPath], allow_markers: bool) -> Result<()> {
    if !allow_markers {
        let mut unfinished = Vec::new();
        for path in paths {
            let Some(content) = read_worktree(git, path)? else {
                continue;
            };
            // Cheap, and enough to skip most files.
            if !content.windows(3).any(|bytes| bytes == b"<<<") {
                continue;
            }
            let size = Attributes::read(git, path).await?.marker_size;
            let regions =
                regions::parse(&decode(&content, TextEncoding::Latin1), size, |_, _| true);
            if regions.iter().any(|r| matches!(r, Region::Conflict(_))) {
                unfinished.push(path.display());
            }
        }
        if !unfinished.is_empty() {
            return Err(GitError::new(
                GitErrorKind::UnmergedFiles,
                format!("conflict markers remain in: {}", unfinished.join(", ")),
            ));
        }
    }
    stage::stage_paths(git, paths).await
}

/// Puts resolved files back in conflict, without changing the worktree. Possible as long as git
/// remembers the versions: until the next change of branch or reset. Only offer it before the
/// operation is over.
pub async fn mark_unresolved(git: &Git, paths: &[RepoPath]) -> Result<()> {
    // Git remembers the versions when a conflict is resolved. `update-index --unresolve` uses them
    // since git 2.42 only.
    let mut index = Vec::new();
    let mut missing: Vec<&RepoPath> = Vec::new();
    let unmerged = self::paths(git).await?;
    for batch in argument_batches(paths) {
        let output = git
            .read("ls-files")
            .args(["--resolve-undo", "-z"])
            .paths(batch)
            .run()
            .await?;
        let mut files = Vec::new();
        parse_entries(&output, &mut files)?;
        for path in batch {
            if unmerged.contains(path) {
                continue;
            }
            let Some(file) = files.iter().find(|file| file.path == *path) else {
                missing.push(path);
                continue;
            };
            let mut push = |info: String| {
                index.extend_from_slice(info.as_bytes());
                index.extend_from_slice(path.as_bytes());
                index.push(0);
            };
            let versions = [(1, &file.base), (2, &file.ours), (3, &file.theirs)];
            let mut is_removed = false;
            for (stage, version) in versions {
                let Some(version) = version else { continue };
                if !is_removed {
                    push(format!("0 {}\t", "0".repeat(version.oid.len())));
                    is_removed = true;
                }
                push(format!("{} {} {stage}\t", version.mode(), version.oid));
            }
        }
    }
    if let Some(path) = missing.first() {
        return Err(GitError::invalid(format!(
            "'{}' was not in conflict",
            path.display()
        )));
    }
    if index.is_empty() {
        return Ok(());
    }
    git.write("update-index")
        .args(["-z", "--index-info"])
        .stdin(index)
        .run()
        .await?;
    Ok(())
}

/// How conflicts are written in files.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ConflictStyle {
    /// Only both sides.
    Merge,
    /// With the original lines between them.
    Diff3,
    /// The same, without the lines common to both sides.
    Zdiff3,
}

/// Puts files back as the operation left them, conflict markers included, even if they were marked
/// as resolved. The configured style is used if none is given. **Destructive.**
pub async fn restore_conflict(
    git: &Git,
    paths: &[RepoPath],
    style: Option<ConflictStyle>,
) -> Result<()> {
    if paths.is_empty() {
        return Ok(());
    }
    mark_unresolved(git, paths).await?;
    let mut merged = Vec::new();
    let (mut ours, mut theirs) = (Vec::new(), Vec::new());
    for file in entries(git, paths).await? {
        match (&file.ours, &file.theirs) {
            (Some(left), Some(right)) if left.is_file() && right.is_file() => {
                merged.push(file.path);
            }
            // Git leaves the version that exists, and ours for what it cannot merge.
            (Some(_), _) => ours.push(file.path),
            (None, Some(_)) => theirs.push(file.path),
            (None, None) => {}
        }
    }
    if !merged.is_empty() {
        git.write("checkout")
            .arg("--quiet")
            .arg(match style {
                None => "--merge",
                Some(ConflictStyle::Merge) => "--conflict=merge",
                Some(ConflictStyle::Diff3) => "--conflict=diff3",
                Some(ConflictStyle::Zdiff3) => "--conflict=zdiff3",
            })
            .paths_from_stdin(&merged)
            .run()
            .await?;
    }
    for (stage, paths) in [("--stage=2", ours), ("--stage=3", theirs)] {
        if paths.is_empty() {
            continue;
        }
        let mut names = Vec::new();
        for path in &paths {
            names.extend_from_slice(path.as_bytes());
            names.push(0);
        }
        git.write("checkout-index")
            .args([stage, "--force", "-z", "--stdin"])
            .stdin(names)
            .run()
            .await?;
    }
    Ok(())
}
