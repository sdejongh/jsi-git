//! Partial checkouts and partial histories: sparse checkout, `backfill` of a partial clone, and
//! deepening a shallow clone.
//!
//! [`set`], [`add`], [`reapply`] and [`disable`] add and remove files of the worktree. Git keeps the
//! files with local changes, but in cone mode it deletes the **ignored** files of the directories that
//! leave: ask [`preview`] first. They run the configured smudge filters. [`backfill`] and
//! [`deepen`] contact the remote, with the programs configured for it.

use std::{
    collections::{BTreeMap, HashSet},
    io::Write,
};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, Result},
    parse::split_once,
    path::RepoPath,
    repo,
    runner::{Cmd, Feature, Git},
    status::{FileKind, StatusOptions, UntrackedFiles, status},
    system, text,
    validate::{RemoteName, Revision, no_nul},
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SparseState {
    pub enabled: bool,
    /// Directories are listed, rather than patterns.
    pub cone: bool,
    pub sparse_index: bool,
    /// Directories in cone mode, patterns otherwise.
    pub patterns: Vec<String>,
}

async fn flag(git: &Git, key: &str) -> Result<Option<bool>> {
    let output = git
        .read("config")
        .args(["--type=bool", "--get", key])
        .ok_codes(&[0, 1])
        .run()
        .await?;
    Ok(output.success().then(|| output.text() == "true"))
}

pub async fn state(git: &Git) -> Result<SparseState> {
    let enabled = flag(git, "core.sparseCheckout").await?.unwrap_or(false);
    let cone = flag(git, "core.sparseCheckoutCone").await?.unwrap_or(true);
    let sparse_index = flag(git, "index.sparse").await?.unwrap_or(false);
    let patterns = if !enabled {
        Vec::new()
    } else if cone {
        let output = git.read("sparse-checkout").arg("list").run().await?;
        text::lossy(&output.stdout).lines().map(unquote).collect()
    } else {
        // Patterns are printed as they are, and can start with a quote.
        let path = repo::git_dir(git).await?.join("info/sparse-checkout");
        text::lossy(&system::read_optional(&path)?.unwrap_or_default())
            .lines()
            .map(str::to_owned)
            .collect()
    };
    Ok(SparseState {
        enabled,
        cone,
        sparse_index,
        patterns,
    })
}

/// Undoes the C-style quoting git applies to unusual names.
fn unquote(line: &str) -> String {
    let Some(body) = line
        .strip_prefix('"')
        .and_then(|line| line.strip_suffix('"'))
    else {
        return line.to_owned();
    };
    let mut bytes = Vec::new();
    let mut rest = body.bytes().peekable();
    while let Some(byte) = rest.next() {
        if byte != b'\\' {
            bytes.push(byte);
            continue;
        }
        let Some(escaped) = rest.next() else { break };
        bytes.push(match escaped {
            b'n' => b'\n',
            b't' => b'\t',
            b'r' => b'\r',
            b'a' => 7,
            b'b' => 8,
            b'f' => 12,
            b'v' => 11,
            b'0'..=b'7' => {
                let mut value = u32::from(escaped - b'0');
                for _ in 0..2 {
                    if let Some(digit) = rest.next_if(|byte| (b'0'..=b'7').contains(byte)) {
                        value = value * 8 + u32::from(digit - b'0');
                    }
                }
                value as u8
            }
            other => other,
        });
    }
    text::lossy(&bytes)
}

/// Git reads a line of its input that starts with a quote as a quoted string.
fn quote(directory: &str) -> String {
    if !directory.starts_with('"') {
        return directory.to_owned();
    }
    let escaped = directory.replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{escaped}\"")
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct SparseOptions {
    /// Patterns of the syntax of `.gitignore` instead of directories.
    #[ts(as = "Option<_>", optional)]
    pub patterns: bool,
    /// Also reduces the index. `None` keeps the current setting.
    pub sparse_index: Option<bool>,
}

fn lines(entries: &[String], cone: bool) -> Result<String> {
    let mut input = String::new();
    for entry in entries {
        no_nul("a sparse entry", entry)?;
        // The file of patterns has one per line, and git corrupts it rather than refusing.
        if entry.contains(['\n', '\r']) {
            return Err(GitError::invalid(
                "sparse checkout cannot handle names with line breaks",
            ));
        }
        if cone {
            input.push_str(&quote(entry));
        } else {
            input.push_str(entry);
        }
        input.push('\n');
    }
    Ok(input)
}

/// A directory of the index, whether it is in the worktree or not.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SparseFolder {
    pub path: RepoPath,
    /// Tracked files inside, at any depth.
    pub files: u32,
}

/// Every file of the index, and whether it is left out of the worktree.
async fn index(git: &Git) -> Result<Vec<(Vec<u8>, bool)>> {
    let output = git
        .read("ls-files")
        .args(["-z", "-t", "--cached", "--deduplicate"])
        .run()
        .await?;
    output
        .nul_fields()
        .map(|entry| match entry {
            [tag, b' ', path @ ..] => Ok((path.to_vec(), *tag == b'S')),
            _ => Err(GitError::parse("the index", entry.escape_ascii())),
        })
        .collect()
}

/// `a/b/c` gives `a` then `a/b`.
fn ancestors(path: &[u8]) -> impl Iterator<Item = &[u8]> {
    let slashes = path.iter().enumerate().filter(|(_, byte)| **byte == b'/');
    slashes.map(|(at, _)| &path[..at])
}

/// The directories to choose from in cone mode, parents before children.
pub async fn folders(git: &Git) -> Result<Vec<SparseFolder>> {
    let mut counts: BTreeMap<Vec<u8>, u32> = BTreeMap::new();
    for (path, _) in index(git).await? {
        for directory in ancestors(&path) {
            if let Some(count) = counts.get_mut(directory) {
                *count += 1;
            } else {
                counts.insert(directory.to_owned(), 1);
            }
        }
    }
    Ok(counts
        .into_iter()
        .map(|(path, files)| SparseFolder {
            path: RepoPath::from_git(path),
            files,
        })
        .collect())
}

/// What [`set`] would do.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SparsePreview {
    /// Files of the index.
    pub total: u32,
    /// Those that would be in the worktree.
    pub kept: u32,
    /// Those that would leave the worktree.
    pub leaving: u32,
    /// Those that would come to the worktree.
    pub arriving: u32,
    /// Files outside that would stay all the same, because they have changes.
    pub changed: Vec<RepoPath>,
    /// Ignored files that git would **delete** with the directories that leave. Nothing keeps a copy.
    pub ignored: Vec<RepoPath>,
}

/// In cone mode, the files directly at the root and in the parents of the chosen directories stay.
struct Cone {
    chosen: HashSet<Vec<u8>>,
    parents: HashSet<Vec<u8>>,
}

impl Cone {
    fn new(entries: &[String]) -> Result<Self> {
        let mut cone = Self {
            chosen: HashSet::new(),
            parents: HashSet::new(),
        };
        for entry in entries {
            let path = text::unescape(entry.trim_matches('/'))?;
            let parents = ancestors(&path).map(<[u8]>::to_vec);
            cone.parents.extend(parents);
            cone.chosen.insert(path);
        }
        Ok(cone)
    }

    fn has(&self, path: &[u8]) -> bool {
        match ancestors(path).last() {
            None => true,
            Some(directory) => {
                self.parents.contains(directory)
                    || ancestors(path).any(|directory| self.chosen.contains(directory))
            }
        }
    }
}

/// Tells what [`set`] would do with the same arguments, without changing anything. With patterns, it
/// needs git 2.41.
pub async fn preview(
    git: &Git,
    entries: &[String],
    options: &SparseOptions,
) -> Result<SparsePreview> {
    let rules = lines(entries, !options.patterns)?;
    let index = index(git).await?;
    let kept: HashSet<Vec<u8>> = if options.patterns {
        git.require(Feature::SparseCheckRules)?;
        let mut file = tempfile::NamedTempFile::new()?;
        file.write_all(rules.as_bytes())?;
        let mut paths = Vec::new();
        for (path, _) in &index {
            paths.extend_from_slice(path);
            paths.push(0);
        }
        let output = git
            .read("sparse-checkout")
            .args(["check-rules", "-z", "--no-cone", "--rules-file"])
            .arg(file.path())
            .stdin(paths)
            .run()
            .await?;
        output.nul_fields().map(<[u8]>::to_vec).collect()
    } else {
        let cone = Cone::new(entries)?;
        let paths = index.iter().map(|(path, _)| path);
        paths.filter(|path| cone.has(path)).cloned().collect()
    };

    let options = StatusOptions {
        untracked: UntrackedFiles::Directories,
        // Git only deletes them in cone mode.
        ignored: !options.patterns,
    };
    let files = status(git, &options).await?.files;
    let of_kind = |kinds: &'static [FileKind]| {
        let files = files.iter().filter(move |file| kinds.contains(&file.kind));
        files.map(|file| &file.path)
    };
    let edited: HashSet<&[u8]> = of_kind(&[FileKind::Tracked, FileKind::Conflicted])
        .map(RepoPath::as_bytes)
        .collect();

    let mut preview = SparsePreview::default();
    let mut directories: HashSet<&[u8]> = HashSet::new();
    let mut kept_directories: HashSet<&[u8]> = HashSet::new();
    for (path, is_absent) in &index {
        preview.total += 1;
        directories.extend(ancestors(path));
        if kept.contains(path) {
            preview.kept += 1;
            preview.arriving += u32::from(*is_absent);
            kept_directories.extend(ancestors(path));
        } else if edited.contains(path.as_slice()) {
            preview.changed.push(RepoPath::from_git(path.clone()));
        } else {
            preview.leaving += u32::from(!is_absent);
        }
    }
    // The highest tracked directory that leaves and contains this path: git looks at it as a whole.
    let leaving = |path: &RepoPath| {
        ancestors(path.as_bytes())
            .find(|directory| !kept_directories.contains(directory))
            .filter(|directory| directories.contains(directory))
            .map(<[u8]>::to_vec)
    };
    // Git keeps a directory with a file it does not know.
    let holding: HashSet<Vec<u8>> = of_kind(&[FileKind::Untracked])
        .filter_map(leaving)
        .collect();
    preview.ignored = of_kind(&[FileKind::Ignored])
        .filter(|path| leaving(path).is_some_and(|at| !holding.contains(&at)))
        .cloned()
        .collect();
    Ok(preview)
}

/// Keeps only the given directories or patterns in the worktree, enabling sparse checkout. In cone
/// mode, the files at the root always stay, and git **deletes** the files that [`preview`] lists as
/// `ignored`.
pub async fn set(git: &Git, entries: &[String], options: &SparseOptions) -> Result<()> {
    let cone = !options.patterns;
    let cmd = git
        .write("sparse-checkout")
        .args(["set", "--stdin"])
        .arg(if cone { "--cone" } else { "--no-cone" });
    with_index(cmd, options.sparse_index)
        .stdin(lines(entries, cone)?)
        .run()
        .await?;
    Ok(())
}

fn with_index(cmd: Cmd, sparse_index: Option<bool>) -> Cmd {
    match sparse_index {
        Some(true) => cmd.arg("--sparse-index"),
        Some(false) => cmd.arg("--no-sparse-index"),
        None => cmd,
    }
}

/// Adds directories or patterns to those of the current mode.
pub async fn add(git: &Git, entries: &[String]) -> Result<()> {
    let cone = flag(git, "core.sparseCheckoutCone").await?.unwrap_or(true);
    git.write("sparse-checkout")
        .args(["add", "--stdin"])
        .stdin(lines(entries, cone)?)
        .run()
        .await?;
    Ok(())
}

/// Applies the patterns again, after a merge or a change brought files back.
pub async fn reapply(git: &Git, sparse_index: Option<bool>) -> Result<()> {
    let cmd = git.write("sparse-checkout").arg("reapply");
    with_index(cmd, sparse_index).run().await?;
    Ok(())
}

/// Brings every file back.
pub async fn disable(git: &Git) -> Result<()> {
    git.write("sparse-checkout").arg("disable").run().await?;
    Ok(())
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct BackfillOptions {
    /// Only what the sparse checkout needs.
    #[ts(as = "Option<_>", optional)]
    pub sparse: bool,
    pub min_batch_size: Option<u32>,
}

/// Downloads the objects missing from a partial clone, in batches. Needs git 2.49.
pub async fn backfill(git: &Git, options: &BackfillOptions) -> Result<()> {
    git.require(Feature::Backfill)?;
    git.write("backfill")
        .arg_if(options.sparse, "--sparse")
        .opt("--min-batch-size=", options.min_batch_size)
        .run()
        .await?;
    Ok(())
}

/// What a clone left on the server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CloneExtent {
    /// The history stops at some commits.
    pub is_shallow: bool,
    /// The remotes that hold the objects missing here. None for a complete clone.
    pub partial: Vec<PartialRemote>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PartialRemote {
    pub name: String,
    /// As git writes it, such as `blob:none` or `blob:limit=1m`.
    pub filter: Option<String>,
}

pub async fn clone_extent(git: &Git) -> Result<CloneExtent> {
    let shallow = git
        .read("rev-parse")
        .arg("--is-shallow-repository")
        .run()
        .await?;
    let output = git
        .read("config")
        .args(["-z", "--get-regexp"])
        .arg(r"^remote\..*\.(promisor|partialclonefilter)$")
        .ok_codes(&[0, 1])
        .run()
        .await?;
    let mut remotes: BTreeMap<String, (bool, Option<String>)> = BTreeMap::new();
    for record in output.nul_fields() {
        let (key, value) = split_once(record, b'\n').unwrap_or((record, b"true"));
        let (key, value) = (text::escape(key), text::lossy(value));
        let Some((name, setting)) = key
            .strip_prefix("remote.")
            .and_then(|key| key.rsplit_once('.'))
        else {
            continue;
        };
        let remote = remotes.entry(name.to_owned()).or_default();
        if setting == "promisor" {
            remote.0 = value == "true";
        } else {
            remote.1 = Some(value);
        }
    }
    Ok(CloneExtent {
        is_shallow: shallow.text() == "true",
        partial: remotes
            .into_iter()
            .filter(|(_, (is_promisor, _))| *is_promisor)
            .map(|(name, (_, filter))| PartialRemote { name, filter })
            .collect(),
    })
}

/// How much more history a shallow clone should get.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum Deepen {
    /// Commits beyond the current limit.
    By { commits: u32 },
    /// Commits from the tips.
    Depth { commits: u32 },
    /// Everything after a date, in any syntax git accepts.
    Since { date: String },
    /// Everything except what a tag or branch of the remote reaches.
    Excluding { revision: Revision },
    /// The whole history.
    Unshallow,
}

/// Fetches more history from a remote, the default one if not given.
pub async fn deepen(git: &Git, remote: Option<&RemoteName>, amount: &Deepen) -> Result<()> {
    let option = match amount {
        Deepen::By { commits: 0 } | Deepen::Depth { commits: 0 } => {
            return Err(GitError::invalid("the number of commits must be positive"));
        }
        Deepen::By { commits } => format!("--deepen={commits}"),
        Deepen::Depth { commits } => format!("--depth={commits}"),
        Deepen::Since { date } => format!("--shallow-since={}", no_nul("the date", date)?),
        Deepen::Excluding { revision } => format!("--shallow-exclude={revision}"),
        Deepen::Unshallow => "--unshallow".to_owned(),
    };
    let cmd = git.write("fetch").progress().arg(option);
    match remote {
        Some(remote) => cmd.rev(remote),
        None => cmd,
    }
    .run()
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quoting_is_reversible() {
        for name in ["plain", "a b", "back\\slash", "\"quoted\\\"", "é"] {
            assert_eq!(unquote(&quote(name)), name);
        }
        assert_eq!(unquote("\"\\303\\251\\t\""), "é\t");
    }
}
