//! Paths of files inside a repository.

use std::{
    ffi::OsString,
    fmt,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, Result},
    text,
};

/// Path of a file relative to the root of the worktree, with `/` separators, as git stores it.
///
/// It is checked when built, including when it is deserialised from the UI: always relative, and
/// unable to leave the worktree or reach into `.git`.
///
/// Git paths are bytes. In TypeScript this is a plain string, except that a byte which is not
/// valid UTF-8 is written as NUL followed by two hexadecimal digits (see [`text::escape`]). The UI
/// sends the string back unchanged, and replaces such sequences only for display.
#[derive(Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(try_from = "String", into = "String")]
#[ts(export, type = "string")]
pub struct RepoPath(Vec<u8>);

impl RepoPath {
    pub fn new(path: impl Into<Vec<u8>>) -> Result<Self> {
        let path = path.into();
        let reject = |why: &str| {
            Err(GitError::invalid(format!(
                "invalid path '{}': {why}",
                text::lossy(&path)
            )))
        };
        // Git writes nested repositories with a trailing slash.
        let body = path.strip_suffix(b"/").unwrap_or(&path);
        if body.is_empty() {
            return reject("it is empty");
        }
        if body.contains(&0) {
            return reject("it contains a NUL character");
        }
        if cfg!(windows) && body.iter().any(|byte| matches!(byte, b'\\' | b':')) {
            return reject("it is not a relative path");
        }
        for component in body.split(|byte| *byte == b'/') {
            match component {
                b"" => return reject("it is not a relative path"),
                b"." | b".." => return reject("it is not normalised"),
                _ if component.eq_ignore_ascii_case(b".git") => {
                    return reject("it is internal to git");
                }
                _ => {}
            }
        }
        Ok(Self(path))
    }

    /// For paths printed by git, which are trusted. Never fails, so that one odd file name (such as
    /// a name with a colon in a repository opened on Windows) does not prevent reading the others.
    pub fn from_git(path: impl Into<Vec<u8>>) -> Self {
        Self(path.into())
    }

    pub fn as_bytes(&self) -> &[u8] {
        &self.0
    }

    /// For messages only.
    pub fn display(&self) -> String {
        text::lossy(&self.0)
    }

    /// As a command argument or a filesystem path relative to the worktree.
    pub fn to_os_string(&self) -> Result<OsString> {
        os_string_from_bytes(self.0.clone())
    }

    /// The file in the worktree whose root is `root`.
    pub fn under(&self, root: &Path) -> Result<PathBuf> {
        Ok(root.join(self.to_os_string()?))
    }
}

/// Converts a path printed by git to the native type.
pub fn os_string_from_bytes(bytes: Vec<u8>) -> Result<OsString> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStringExt;
        Ok(OsString::from_vec(bytes))
    }
    #[cfg(not(unix))]
    {
        // Git for Windows prints UTF-8.
        String::from_utf8(bytes)
            .map(OsString::from)
            .map_err(|error| {
                GitError::invalid(format!(
                    "path '{}' is not valid on this system",
                    text::lossy(error.as_bytes())
                ))
            })
    }
}

/// Splits a list of any length for the commands that only take paths as arguments (see
/// [`Cmd::paths`](crate::runner::Cmd::paths)), whose number is limited by the system.
pub fn argument_batches(paths: &[RepoPath]) -> impl Iterator<Item = &[RepoPath]> {
    const MAX_BYTES: usize = 16 * 1024;
    let mut rest = paths;
    std::iter::from_fn(move || {
        let mut size = 0;
        let fitting = rest
            .iter()
            .take_while(|path| {
                size += path.0.len() + 3;
                size <= MAX_BYTES
            })
            .count();
        let (batch, after) = rest.split_at(fitting.max(1).min(rest.len()));
        rest = after;
        (!batch.is_empty()).then_some(batch)
    })
}

impl fmt::Debug for RepoPath {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "RepoPath({:?})", text::escape(&self.0))
    }
}

impl From<RepoPath> for String {
    fn from(path: RepoPath) -> Self {
        text::escape(&path.0)
    }
}

impl TryFrom<String> for RepoPath {
    type Error = GitError;
    fn try_from(path: String) -> Result<Self> {
        Self::new(text::unescape(&path)?)
    }
}

impl TryFrom<&str> for RepoPath {
    type Error = GitError;
    fn try_from(path: &str) -> Result<Self> {
        Self::new(text::unescape(path)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_odd_but_legal_names() {
        for path in [
            "a",
            "a b/c",
            "-rf",
            ":(top)x",
            "*",
            "é\n",
            "a/.gitignore",
            "sub/",
            "...",
        ] {
            if cfg!(windows) && path.contains(':') {
                continue;
            }
            assert_eq!(String::from(RepoPath::try_from(path).unwrap()), path);
        }
    }

    #[test]
    fn rejects_escapes_from_the_worktree() {
        for path in [
            "",
            "/",
            "/etc/passwd",
            "../x",
            "a/../../x",
            "a//b",
            "./a",
            ".git/config",
            "a/.GIT/x",
            "a\0b",
        ] {
            assert!(RepoPath::try_from(path).is_err(), "{path:?}");
        }
        #[cfg(windows)]
        for path in ["C:/x", "a\\..\\..\\x"] {
            assert!(RepoPath::try_from(path).is_err(), "{path:?}");
        }
    }

    #[test]
    fn batches_cover_everything_in_order() {
        let long = "x".repeat(20_000);
        let mut paths: Vec<RepoPath> = (0..5_000)
            .map(|n| RepoPath::from_git(n.to_string()))
            .collect();
        paths.insert(3, RepoPath::from_git(long));
        let batches: Vec<_> = argument_batches(&paths).collect();
        assert!(batches.len() > 2);
        assert_eq!(batches.concat(), paths);
        assert_eq!(argument_batches(&[]).count(), 0);
    }

    #[test]
    fn non_utf8_survives_json() {
        let path = RepoPath::new(b"caf\xe9/x".to_vec()).unwrap();
        let json = serde_json::to_string(&path).unwrap();
        assert_eq!(serde_json::from_str::<RepoPath>(&json).unwrap(), path);
        assert!(serde_json::from_str::<RepoPath>("\"../x\"").is_err());
    }
}
