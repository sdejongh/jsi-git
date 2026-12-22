//! Finding git, and knowing what the installed version can do.

use std::{
    collections::HashSet,
    env,
    path::{Path, PathBuf},
    sync::Arc,
};

use serde::{Deserialize, Serialize};
use tokio::sync::OnceCell;
use ts_rs::TS;

use super::Git;
use crate::error::{GitError, GitErrorKind, Result};

/// Older versions are refused at startup.
pub const MINIMUM_VERSION: (u32, u32) = (2, 40);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitVersion {
    pub major: u32,
    pub minor: u32,
    pub patch: u32,
    /// As printed, such as `2.47.1.windows.2`.
    pub full: String,
}

/// Features newer than [`MINIMUM_VERSION`]. Add one here rather than comparing versions elsewhere.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum Feature {
    /// `%(ahead-behind:<rev>)` in `for-each-ref`.
    AheadBehindFormat,
    /// `git replay`.
    Replay,
    /// `init --ref-format=reftable`.
    Reftable,
    /// `cherry-pick --empty`.
    CherryPickEmpty,
    /// `git refs migrate`. It came with 2.46, but refused repositories with reflogs, and then lost
    /// the stashes until 2.49.
    RefsMigrate,
    /// `git backfill`.
    Backfill,
    /// `git stash export` and `import`.
    StashExport,
    /// `git last-modified`.
    LastModified,
    /// `git history`.
    History,
    /// `worktree add --orphan`.
    WorktreeOrphan,
    /// `git var GIT_ATTR_GLOBAL`.
    GlobalAttributesPath,
    /// `git sparse-checkout check-rules`.
    SparseCheckRules,
    /// `%GT` in `log`, which crashes older versions when a signature cannot be checked.
    SignatureTrust,
    /// Strategy options of `merge-tree`.
    MergeTreeOptions,
    /// `rebase.autoSquash` without `--interactive`.
    PlainAutosquash,
    /// Marks of the ignored commits in `blame --porcelain`.
    BlameMarks,
    /// `blame` uses `.git-blame-ignore-revs` without being asked.
    BlameDefaultIgnoreFile,
}

impl Feature {
    const fn since(self) -> (u32, u32) {
        match self {
            Self::AheadBehindFormat => (2, 41),
            Self::Replay => (2, 44),
            Self::Reftable => (2, 45),
            Self::CherryPickEmpty => (2, 45),
            Self::RefsMigrate => (2, 49),
            Self::Backfill => (2, 49),
            Self::StashExport => (2, 51),
            Self::LastModified => (2, 52),
            Self::History => (2, 54),
            Self::WorktreeOrphan => (2, 42),
            Self::GlobalAttributesPath => (2, 42),
            Self::SparseCheckRules => (2, 41),
            Self::SignatureTrust => (2, 41),
            Self::MergeTreeOptions => (2, 43),
            Self::PlainAutosquash => (2, 44),
            Self::BlameMarks => (2, 50),
            Self::BlameDefaultIgnoreFile => (2, 98),
        }
    }
}

impl GitVersion {
    /// Parses the output of `git version`.
    pub fn parse(output: &str) -> Result<Self> {
        let full = output
            .trim()
            .strip_prefix("git version ")
            .and_then(|rest| rest.split_whitespace().next())
            .ok_or_else(|| GitError::parse("git version", output.escape_debug()))?;
        // Release candidates look like `2.55.0-rc1` or `2.55.0.rc1`, builds like `2.55.GIT`.
        let mut numbers = full
            .split(['.', '-'])
            .map_while(|part| part.parse::<u32>().ok());
        let (Some(major), Some(minor)) = (numbers.next(), numbers.next()) else {
            return Err(GitError::parse("git version", output.escape_debug()));
        };
        Ok(Self {
            major,
            minor,
            patch: numbers.next().unwrap_or(0),
            full: full.to_owned(),
        })
    }

    pub fn at_least(&self, major: u32, minor: u32) -> bool {
        (self.major, self.minor) >= (major, minor)
    }

    pub fn supports(&self, feature: Feature) -> bool {
        let (major, minor) = feature.since();
        self.at_least(major, minor)
    }

    pub fn require(&self, feature: Feature) -> Result<()> {
        if self.supports(feature) {
            return Ok(());
        }
        let (major, minor) = feature.since();
        Err(GitError::new(
            GitErrorKind::Unsupported,
            format!(
                "this needs git {major}.{minor} or later, and git {} is installed",
                self.full
            ),
        ))
    }
}

/// An installed git, checked to be recent enough.
#[derive(Debug)]
pub struct GitBinary {
    path: PathBuf,
    version: GitVersion,
    subcommands: OnceCell<HashSet<String>>,
}

impl GitBinary {
    /// Uses `configured` if given (from the settings), otherwise looks for git on the system.
    pub async fn discover(configured: Option<&Path>) -> Result<Arc<Self>> {
        let path = match configured {
            Some(path) => path.to_owned(),
            None => find_git().ok_or_else(|| {
                GitError::new(
                    GitErrorKind::GitNotFound,
                    "git is not installed or not in PATH",
                )
            })?,
        };
        Self::at(path).await
    }

    async fn at(path: PathBuf) -> Result<Arc<Self>> {
        let unknown = Arc::new(Self {
            path: path.clone(),
            version: GitVersion {
                major: 0,
                minor: 0,
                patch: 0,
                full: String::new(),
            },
            subcommands: OnceCell::new(),
        });
        let output = Git::new(unknown, env::temp_dir())
            .read("version")
            .run()
            .await?;
        let version = GitVersion::parse(&output.text())?;
        let (major, minor) = MINIMUM_VERSION;
        if !version.at_least(major, minor) {
            return Err(GitError::new(
                GitErrorKind::GitTooOld,
                format!(
                    "git {} is installed, but git {major}.{minor} or later is needed",
                    version.full
                ),
            ));
        }
        Ok(Arc::new(Self {
            path,
            version,
            subcommands: OnceCell::new(),
        }))
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn version(&self) -> &GitVersion {
        &self.version
    }

    pub(super) async fn has_subcommand(&self, git: &Git, name: &str) -> Result<bool> {
        let subcommands = self
            .subcommands
            .get_or_try_init(async || {
                let output = git.read("--list-cmds=main,others,nohelpers").run().await?;
                Ok::<_, GitError>(output.text().lines().map(str::to_owned).collect())
            })
            .await?;
        Ok(subcommands.contains(name))
    }
}

/// Looks in `PATH`, then where the usual installers put git: a desktop application does not always
/// inherit the `PATH` of the user's shell.
fn find_git() -> Option<PathBuf> {
    let name = if cfg!(windows) { "git.exe" } else { "git" };
    let from_path = env::var_os("PATH")
        .map(|path| env::split_paths(&path).collect::<Vec<_>>())
        .unwrap_or_default();
    from_path
        .into_iter()
        // A relative entry would run a `git` found in the current directory.
        .filter(|dir| dir.is_absolute())
        .chain(usual_directories())
        .map(|dir| dir.join(name))
        .find(|candidate| candidate.is_file())
}

#[cfg(windows)]
fn usual_directories() -> Vec<PathBuf> {
    [
        ("ProgramFiles", "Git\\cmd"),
        ("ProgramW6432", "Git\\cmd"),
        ("ProgramFiles(x86)", "Git\\cmd"),
        ("LOCALAPPDATA", "Programs\\Git\\cmd"),
        ("USERPROFILE", "scoop\\apps\\git\\current\\cmd"),
    ]
    .into_iter()
    .filter_map(|(base, rest)| Some(PathBuf::from(env::var_os(base)?).join(rest)))
    .collect()
}

#[cfg(not(windows))]
fn usual_directories() -> Vec<PathBuf> {
    [
        "/usr/bin",
        "/usr/local/bin",
        "/opt/homebrew/bin",
        "/snap/bin",
    ]
    .map(PathBuf::from)
    .to_vec()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_of_all_shapes() {
        for (output, expected) in [
            ("git version 2.54.0\n", (2, 54, 0)),
            ("git version 2.47.1.windows.2", (2, 47, 1)),
            ("git version 2.39.5 (Apple Git-154)", (2, 39, 5)),
            ("git version 2.55.0-rc1", (2, 55, 0)),
            ("git version 2.55.GIT", (2, 55, 0)),
        ] {
            let version = GitVersion::parse(output).unwrap();
            assert_eq!((version.major, version.minor, version.patch), expected);
        }
        assert!(GitVersion::parse("hello").is_err());
    }

    #[test]
    fn features_follow_the_version() {
        let version = GitVersion::parse("git version 2.45.3").unwrap();
        assert!(version.supports(Feature::Reftable));
        assert_eq!(
            version.require(Feature::Backfill).unwrap_err().kind,
            GitErrorKind::Unsupported
        );
    }
}
