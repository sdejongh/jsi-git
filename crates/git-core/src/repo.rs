//! Opening and creating repositories, HEAD, and the operation in progress.

use std::{
    fs,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, GitErrorKind, Result},
    path::os_string_from_bytes,
    runner::{Feature, Git},
    text,
    validate::{BranchName, Revision},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ObjectFormat {
    Sha1,
    Sha256,
}

impl ObjectFormat {
    fn as_str(self) -> &'static str {
        match self {
            Self::Sha1 => "sha1",
            Self::Sha256 => "sha256",
        }
    }
}

/// How refs are stored.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum RefFormat {
    Files,
    Reftable,
}

/// What does not change while a repository is open.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RepoInfo {
    /// Root of the worktree. `None` for a bare repository.
    pub worktree: Option<String>,
    /// Private to this worktree when it is a linked one.
    pub git_dir: String,
    /// Shared by all worktrees.
    pub common_dir: String,
    pub is_bare: bool,
    pub is_shallow: bool,
    /// Whether this is a worktree added with `git worktree add`.
    pub is_linked_worktree: bool,
    pub object_format: ObjectFormat,
    pub ref_format: RefFormat,
}

/// An open repository.
#[derive(Debug, Clone)]
pub struct Repo {
    /// Bound to the root of the worktree, or to the git directory of a bare repository.
    pub git: Git,
    pub git_dir: PathBuf,
    pub common_dir: PathBuf,
    pub info: RepoInfo,
}

/// Opens the repository that contains the directory of `git`.
pub async fn open(git: &Git) -> Result<Repo> {
    let flags = git
        .read("rev-parse")
        .args([
            "--is-bare-repository",
            "--is-inside-work-tree",
            "--is-shallow-repository",
            "--show-object-format",
        ])
        .run()
        .await?
        .text();
    let flags: Vec<&str> = flags.lines().collect();
    let [bare, inside_worktree, shallow, object_format] = flags[..] else {
        return Err(GitError::parse("the repository", format!("{flags:?}")));
    };

    // One command per path, because a path can contain line breaks.
    let git_dir = git_dir(git).await?;
    let common_dir = rev_parse_path(git, "--git-common-dir").await?;
    let is_bare = bare == "true";
    let worktree = if inside_worktree == "true" {
        Some(rev_parse_path(git, "--show-toplevel").await?)
    } else if is_bare {
        None
    } else {
        // Inside `.git`, which users do select in file dialogs.
        let parent = git_dir.parent().unwrap_or(&git_dir);
        Some(rev_parse_path(&git.at(parent), "--show-toplevel").await?)
    };

    let info = RepoInfo {
        worktree: worktree.as_deref().map(path_text),
        git_dir: path_text(&git_dir),
        common_dir: path_text(&common_dir),
        is_bare,
        is_shallow: shallow == "true",
        is_linked_worktree: git_dir != common_dir,
        object_format: match object_format {
            "sha256" => ObjectFormat::Sha256,
            _ => ObjectFormat::Sha1,
        },
        ref_format: if common_dir.join("reftable").is_dir() {
            RefFormat::Reftable
        } else {
            RefFormat::Files
        },
    };
    Ok(Repo {
        git: git.at(worktree.unwrap_or_else(|| git_dir.clone())),
        git_dir,
        common_dir,
        info,
    })
}

/// The git directory of the current worktree, as an absolute path.
pub async fn git_dir(git: &Git) -> Result<PathBuf> {
    rev_parse_path(git, "--git-dir").await
}

async fn rev_parse_path(git: &Git, option: &str) -> Result<PathBuf> {
    let mut path = git
        .read("rev-parse")
        .args(["--path-format=absolute", option])
        .run()
        .await?
        .stdout;
    if path.last() == Some(&b'\n') {
        path.pop();
    }
    os_string_from_bytes(path).map(PathBuf::from)
}

/// A native path as the UI receives it. Native paths never come back from the UI.
fn path_text(path: &Path) -> String {
    text::escape(path.as_os_str().as_encoded_bytes())
}

/// Finds the repositories under a directory, down to `max_depth` levels, sorted by path. Does not
/// look inside the repositories it finds, nor in hidden directories. Unreadable directories are
/// skipped.
pub async fn scan(directory: PathBuf, max_depth: usize) -> Result<Vec<PathBuf>> {
    fn visit(directory: &Path, depth: usize, found: &mut Vec<PathBuf>) {
        let is_bare = || {
            directory.join("HEAD").is_file()
                && directory.join("objects").is_dir()
                && directory.join("refs").is_dir()
        };
        if directory.join(".git").exists() || is_bare() {
            found.push(directory.to_owned());
            return;
        }
        if depth == 0 {
            return;
        }
        for entry in fs::read_dir(directory).into_iter().flatten().flatten() {
            let hidden = entry.file_name().as_encoded_bytes().starts_with(b".");
            // `file_type` does not follow symbolic links, which could loop.
            if !hidden && entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                visit(&entry.path(), depth - 1, found);
            }
        }
    }

    tokio::task::spawn_blocking(move || {
        let mut found = Vec::new();
        visit(&directory, max_depth, &mut found);
        found.sort();
        found
    })
    .await
    .map_err(|error| GitError::new(GitErrorKind::Io, error.to_string()))
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct InitOptions {
    /// `init.defaultBranch` if not given.
    pub initial_branch: Option<BranchName>,
    #[ts(as = "Option<_>", optional)]
    pub bare: bool,
    pub object_format: Option<ObjectFormat>,
    pub ref_format: Option<RefFormat>,
}

/// Creates a repository in `directory`, which is created if needed. `git` can be bound to any
/// existing directory.
pub async fn init(git: &Git, directory: &Path, options: &InitOptions) -> Result<Repo> {
    if options.ref_format == Some(RefFormat::Reftable) {
        git.require(Feature::Reftable)?;
    }
    fs::create_dir_all(directory)?;
    let git = git.at(directory);
    git.write("init")
        .arg("--quiet")
        .arg_if(options.bare, "--bare")
        .opt("--initial-branch=", options.initial_branch.as_ref())
        .opt(
            "--object-format=",
            options.object_format.map(ObjectFormat::as_str),
        )
        .opt(
            "--ref-format=",
            // `files` is the only format of the versions without this option.
            options
                .ref_format
                .filter(|format| *format == RefFormat::Reftable)
                .map(|_| "reftable"),
        )
        .run()
        .await?;
    open(&git).await
}

/// Where HEAD points.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum Head {
    /// A branch without any commit yet, as in a new repository.
    Unborn {
        branch: String,
    },
    Branch {
        branch: String,
        oid: String,
    },
    Detached {
        oid: String,
    },
}

pub async fn head(git: &Git) -> Result<Head> {
    let symbolic = git
        .read("symbolic-ref")
        .args(["--quiet", "HEAD"])
        .ok_codes(&[0, 1])
        .run()
        .await?;
    let branch = symbolic.success().then(|| {
        let name = text::escape(symbolic.stdout.trim_ascii_end());
        name.strip_prefix("refs/heads/")
            .map(str::to_owned)
            .unwrap_or(name)
    });
    let oid = try_resolve(git, &Revision::head()).await?;
    match (branch, oid) {
        (Some(branch), Some(oid)) => Ok(Head::Branch { branch, oid }),
        (Some(branch), None) => Ok(Head::Unborn { branch }),
        (None, Some(oid)) => Ok(Head::Detached { oid }),
        (None, None) => Err(GitError::new(
            GitErrorKind::CorruptRepository,
            "HEAD does not point to a commit",
        )),
    }
}

/// Number of commits reachable from the refs and HEAD, restore points aside.
pub async fn commit_count(git: &Git) -> Result<u32> {
    let output = git
        .read("rev-list")
        .args([
            "--count",
            "--exclude=refs/jsi-git/*",
            "--exclude=refs/stash",
        ])
        .args(["--exclude=refs/notes/*", "--all"])
        .run()
        .await?;
    let count = output.text();
    count
        .trim()
        .parse()
        .map_err(|_| GitError::parse("a number of commits", &count))
}

/// The id of the commit a revision leads to, or `None` if there is no such commit.
pub async fn try_resolve(git: &Git, revision: &Revision) -> Result<Option<String>> {
    let output = git
        .read("rev-parse")
        .args(["--verify", "--quiet"])
        .rev(revision.peeled())
        .output()
        .await?;
    Ok(output.success().then(|| output.text()))
}

/// The id of the commit a revision leads to.
pub async fn resolve(git: &Git, revision: &Revision) -> Result<String> {
    try_resolve(git, revision).await?.ok_or_else(|| {
        GitError::new(
            GitErrorKind::RevisionNotFound,
            format!("'{revision}' does not lead to a commit"),
        )
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum OperationKind {
    Merge,
    Rebase,
    /// `git am`.
    ApplyMailbox,
    CherryPick,
    Revert,
    Bisect,
}

/// An operation that stopped and waits to be continued or aborted.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Operation {
    pub kind: OperationKind,
    /// The commits being merged, or the one being applied or reverted.
    pub commits: Vec<String>,
    /// The branch being rebased, or the one bisect started from. `None` if HEAD was detached.
    pub branch: Option<String>,
    /// The commit a rebase builds upon.
    pub onto: Option<String>,
    /// Current step, from 1, of a rebase or of a series of patches.
    pub step: Option<u32>,
    pub total: Option<u32>,
}

impl Operation {
    fn new(kind: OperationKind) -> Self {
        Self {
            kind,
            commits: Vec::new(),
            branch: None,
            onto: None,
            step: None,
            total: None,
        }
    }
}

/// The operations in progress, the one to finish first at the front. Usually none or one, but a
/// bisect can contain any other.
pub async fn operations(git: &Git) -> Result<Vec<Operation>> {
    let git_dir = git_dir(git).await?;
    let read = |name: &str| -> Option<String> {
        let content = fs::read(git_dir.join(name)).ok()?;
        Some(text::lossy(&content).trim_end().to_owned())
    };
    let number = |name: &str| read(name)?.parse().ok();
    let branch = |name: &str| read(name)?.strip_prefix("refs/heads/").map(str::to_owned);
    // Unlike the other states, these are refs, which only git can read in every format.
    let pseudo_ref = async |name: &str| try_resolve(git, &Revision::new(name)?).await;

    let mut found = Vec::new();
    if git_dir.join("rebase-merge").is_dir() {
        found.push(Operation {
            commits: pseudo_ref("REBASE_HEAD").await?.into_iter().collect(),
            branch: branch("rebase-merge/head-name"),
            onto: read("rebase-merge/onto"),
            step: number("rebase-merge/msgnum"),
            total: number("rebase-merge/end"),
            ..Operation::new(OperationKind::Rebase)
        });
    } else if git_dir.join("rebase-apply").is_dir() {
        let is_rebase = git_dir.join("rebase-apply/rebasing").exists();
        found.push(Operation {
            commits: read("rebase-apply/original-commit").into_iter().collect(),
            branch: branch("rebase-apply/head-name"),
            onto: read("rebase-apply/onto"),
            step: number("rebase-apply/next"),
            total: number("rebase-apply/last"),
            ..Operation::new(if is_rebase {
                OperationKind::Rebase
            } else {
                OperationKind::ApplyMailbox
            })
        });
    }

    if let Some(heads) = read("MERGE_HEAD") {
        found.push(Operation {
            commits: heads.lines().map(str::to_owned).collect(),
            ..Operation::new(OperationKind::Merge)
        });
    }

    // A rebase cherry-picks internally: that is not an operation of its own.
    if found.is_empty() {
        // Between two commits of a series, only the todo list remains.
        let todo = read("sequencer/todo").unwrap_or_default();
        for (kind, name, verb) in [
            (OperationKind::CherryPick, "CHERRY_PICK_HEAD", "pick "),
            (OperationKind::Revert, "REVERT_HEAD", "revert "),
        ] {
            let commit = pseudo_ref(name).await?;
            if commit.is_some() || todo.starts_with(verb) {
                found.push(Operation {
                    commits: commit.into_iter().collect(),
                    ..Operation::new(kind)
                });
                break;
            }
        }
    }

    if git_dir.join("BISECT_LOG").exists() {
        found.push(Operation {
            // A branch name, or a commit id if HEAD was detached.
            branch: match read("BISECT_START") {
                Some(start) if !is_object_id(&start) => Some(start),
                _ => None,
            },
            ..Operation::new(OperationKind::Bisect)
        });
    }
    Ok(found)
}

pub(crate) fn is_object_id(text: &str) -> bool {
    matches!(text.len(), 40 | 64) && text.bytes().all(|byte| byte.is_ascii_hexdigit())
}
