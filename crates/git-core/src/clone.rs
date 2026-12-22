//! Cloning, with progress, and cancellation that leaves nothing behind.

use std::{
    fs, io,
    path::{Path, PathBuf},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, GitErrorKind, Result},
    repo::{self, Repo},
    runner::Git,
    validate::{BranchName, RemoteName, RemoteUrl, no_nul},
};

/// What a partial clone leaves on the server, to download when needed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum CloneFilter {
    /// All file contents.
    NoBlobs,
    /// Files larger than this.
    BlobLimit { bytes: u32 },
    /// Trees and files below this depth; 0 for all of them.
    TreeDepth { depth: u32 },
}

impl CloneFilter {
    fn value(self) -> String {
        match self {
            Self::NoBlobs => "blob:none".to_owned(),
            Self::BlobLimit { bytes } => format!("blob:limit={bytes}"),
            Self::TreeDepth { depth } => format!("tree:{depth}"),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct CloneOptions {
    /// Branch or tag to check out instead of the default one.
    pub branch: Option<BranchName>,
    /// Name of the remote. The configuration decides if not given, `origin` by default.
    pub remote_name: Option<RemoteName>,
    /// Only the last commits.
    pub depth: Option<u32>,
    pub shallow_since: Option<String>,
    /// Only follows one branch. The default of git with a depth.
    pub single_branch: Option<bool>,
    #[ts(as = "Option<_>", optional)]
    pub no_tags: bool,
    pub filter: Option<CloneFilter>,
    /// Also clones the submodules.
    #[ts(as = "Option<_>", optional)]
    pub recurse_submodules: bool,
    #[ts(as = "Option<_>", optional)]
    pub shallow_submodules: bool,
    /// Submodules and files fetched in parallel.
    pub jobs: Option<u32>,
    #[ts(as = "Option<_>", optional)]
    pub bare: bool,
    /// A bare copy of all refs, to back up or move a repository.
    #[ts(as = "Option<_>", optional)]
    pub mirror: bool,
    #[ts(as = "Option<_>", optional)]
    pub no_checkout: bool,
    /// Only checks out the files at the root, for sparse checkout.
    #[ts(as = "Option<_>", optional)]
    pub sparse: bool,
}

/// Clones into `destination`, which must not exist or be an empty directory, and opens the result.
/// Cancel with the token of `git`: what the clone created is removed, and nothing else.
pub async fn clone(
    git: &Git,
    url: &RemoteUrl,
    destination: &Path,
    options: &CloneOptions,
) -> Result<Repo> {
    let destination = git.cwd().join(destination);
    let shallow_since = match &options.shallow_since {
        Some(date) => Some(no_nul("the date", date)?),
        None => None,
    };
    let before = Before::look(&destination)?;
    let partial = options.depth.is_some() || shallow_since.is_some() || options.filter.is_some();
    let command = git
        .write("clone")
        .progress()
        // Git ignores a depth or a filter for a path, unless it goes through the protocol.
        .arg_if(partial, "--no-local")
        .opt("--branch=", options.branch.as_ref())
        .opt("--origin=", options.remote_name.as_ref())
        .opt("--depth=", options.depth)
        .opt("--shallow-since=", shallow_since)
        .arg_if(options.single_branch == Some(true), "--single-branch")
        .arg_if(options.single_branch == Some(false), "--no-single-branch")
        .arg_if(options.no_tags, "--no-tags")
        .opt("--filter=", options.filter.map(CloneFilter::value))
        .arg_if(options.recurse_submodules, "--recurse-submodules")
        .arg_if(options.shallow_submodules, "--shallow-submodules")
        .opt("--jobs=", options.jobs)
        .arg_if(options.bare, "--bare")
        .arg_if(options.mirror, "--mirror")
        .arg_if(options.no_checkout, "--no-checkout")
        .arg_if(options.sparse, "--sparse")
        .arg("--")
        .arg(url)
        .arg(&destination);
    if let Err(error) = command.run().await {
        // Git cleans up after its own failures, but not when it is killed.
        if error.is(GitErrorKind::Cancelled) {
            before.remove_what_appeared().await?;
        }
        return Err(error);
    }
    // The token may be cancelled by now: the clone is complete, open it all the same.
    repo::open(&git.with_cancel(Default::default()).at(&destination)).await
}

/// What existed before cloning.
struct Before {
    destination: PathBuf,
    existed: bool,
    /// Parents of the destination that did not exist, the deepest first.
    missing_parents: Vec<PathBuf>,
}

impl Before {
    fn look(destination: &Path) -> Result<Self> {
        let existed = match fs::read_dir(destination) {
            Ok(mut entries) => {
                if entries.next().is_some() {
                    return Err(GitError::new(
                        GitErrorKind::AlreadyExists,
                        format!("'{}' is not empty", destination.display()),
                    ));
                }
                true
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => false,
            Err(error) if error.kind() == io::ErrorKind::NotADirectory => {
                return Err(GitError::new(
                    GitErrorKind::AlreadyExists,
                    format!("'{}' is a file", destination.display()),
                ));
            }
            Err(error) => return Err(error.into()),
        };
        let missing_parents = destination
            .ancestors()
            .skip(1)
            .take_while(|parent| !parent.as_os_str().is_empty() && !parent.exists())
            .map(Path::to_owned)
            .collect();
        Ok(Self {
            destination: destination.to_owned(),
            existed,
            missing_parents,
        })
    }

    async fn remove_what_appeared(&self) -> Result<()> {
        // On Windows, files stay in use for a moment after their process is killed.
        let mut attempts = 0;
        loop {
            let result = if self.existed {
                empty(&self.destination)
            } else {
                // Symbolic links are removed, not followed.
                fs::remove_dir_all(&self.destination)
            };
            match result {
                Ok(()) => break,
                Err(error) if error.kind() == io::ErrorKind::NotFound => break,
                Err(error) if attempts == 20 => return Err(error.into()),
                Err(_) => {
                    attempts += 1;
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            }
        }
        for parent in &self.missing_parents {
            // Fails if something else is there now, which must stay.
            if fs::remove_dir(parent).is_err() {
                break;
            }
        }
        Ok(())
    }
}

fn empty(directory: &Path) -> io::Result<()> {
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            fs::remove_dir_all(entry.path())?;
        } else {
            fs::remove_file(entry.path())?;
        }
    }
    Ok(())
}
