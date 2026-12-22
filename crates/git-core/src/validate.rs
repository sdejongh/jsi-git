//! Names and revisions typed by the user or sent by the UI.
//!
//! Parse, don't validate: functions of this crate take these types rather than strings, so an
//! unchecked value cannot reach a command line. They are checked when deserialised too, so a Tauri
//! command only has to declare them as arguments. None of them can be read as an option by git.

use std::fmt;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::error::{GitError, Result};

/// Declares a checked string: `new`, `as_str`, serde with validation, and a TypeScript alias.
///
/// `$check` returns the reason of the refusal.
macro_rules! checked_string {
    ($(#[$meta:meta])* $name:ident, $what:literal, $check:expr) => {
        $(#[$meta])*
        #[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, serde::Serialize, serde::Deserialize, ts_rs::TS)]
        #[serde(try_from = "String", into = "String")]
        #[ts(export, type = "string")]
        pub struct $name(String);

        impl $name {
            pub fn new(value: impl Into<String>) -> $crate::error::Result<Self> {
                let value = value.into();
                let check: fn(&str) -> std::result::Result<(), &'static str> = $check;
                match check(&value) {
                    Ok(()) => Ok(Self(value)),
                    Err(why) => Err($crate::error::GitError::invalid(format!(
                        concat!("invalid ", $what, " '{}': {}"),
                        value.escape_debug(),
                        why
                    ))),
                }
            }

            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl std::fmt::Display for $name {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str(&self.0)
            }
        }

        impl AsRef<std::ffi::OsStr> for $name {
            fn as_ref(&self) -> &std::ffi::OsStr {
                self.0.as_ref()
            }
        }

        impl From<$name> for String {
            fn from(value: $name) -> Self {
                value.0
            }
        }

        impl TryFrom<String> for $name {
            type Error = $crate::error::GitError;
            fn try_from(value: String) -> $crate::error::Result<Self> {
                Self::new(value)
            }
        }

        impl TryFrom<&str> for $name {
            type Error = $crate::error::GitError;
            fn try_from(value: &str) -> $crate::error::Result<Self> {
                Self::new(value)
            }
        }
    };
}

pub(crate) use checked_string;

checked_string!(
    /// Short name of a branch, without `refs/heads/`.
    BranchName,
    "branch name",
    |name| {
        if name == "HEAD" {
            return Err("this name is reserved");
        }
        check_ref_name(name)
    }
);

impl BranchName {
    /// Unambiguous even if a tag has the same name. Prefer it wherever git accepts a revision.
    pub fn full_ref(&self) -> String {
        format!("refs/heads/{}", self.0)
    }
}

checked_string!(
    /// Short name of a tag, without `refs/tags/`.
    TagName,
    "tag name",
    |name| {
        if name == "HEAD" {
            return Err("this name is reserved");
        }
        check_ref_name(name)
    }
);

impl TagName {
    /// Unambiguous even if a branch has the same name.
    pub fn full_ref(&self) -> String {
        format!("refs/tags/{}", self.0)
    }
}

checked_string!(
    /// Full name of a ref, such as `refs/heads/main`.
    FullRefName,
    "ref name",
    |name| {
        if !name.starts_with("refs/") {
            return Err("it must start with refs/");
        }
        check_ref_name(name)
    }
);

checked_string!(
    /// Name of a configured remote. For a URL, use [`RemoteUrl`].
    RemoteName,
    "remote name",
    check_ref_name
);

checked_string!(
    /// URL or path of a repository to clone, fetch from or push to.
    RemoteUrl,
    "repository address",
    |url| {
        if url.trim().is_empty() {
            return Err("it is empty");
        }
        if url.starts_with('-') {
            return Err("it cannot start with '-'");
        }
        if url.chars().any(char::is_control) {
            return Err("it contains a control character");
        }
        // `ext::` runs arbitrary commands and `fd::` makes no sense here.
        if url.starts_with("ext::") || url.starts_with("fd::") {
            return Err("this transport is not allowed");
        }
        Ok(())
    }
);

checked_string!(
    /// One revision, in any syntax of `gitrevisions(7)` that designates a single object:
    /// `HEAD~2`, `v1.0^{}`, `main@{yesterday}`, `:/text`...
    Revision,
    "revision",
    |revision| {
        if revision.is_empty() {
            return Err("it is empty");
        }
        if revision.starts_with('-') {
            return Err("it cannot start with '-'");
        }
        if revision.chars().any(char::is_control) {
            return Err("it contains a control character");
        }
        if revision.starts_with('^') || has_range(revision) {
            return Err("a single revision is expected, not a range");
        }
        Ok(())
    }
);

impl Revision {
    pub fn head() -> Self {
        Self("HEAD".to_owned())
    }

    /// The commit this revision leads to, through tags. Fails in git if there is none.
    pub fn peeled(&self) -> String {
        format!("{}^{{commit}}", self.0)
    }
}

checked_string!(
    /// Id of a commit, complete or abbreviated. Unlike a [`Revision`], it always designates the same
    /// commit.
    CommitId,
    "commit id",
    |id| {
        if !(4..=64).contains(&id.len()) || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err("it is not a hexadecimal number of 4 to 64 digits");
        }
        Ok(())
    }
);

impl From<CommitId> for Revision {
    fn from(id: CommitId) -> Self {
        Self(id.0)
    }
}

impl From<BranchName> for Revision {
    fn from(name: BranchName) -> Self {
        Self(name.full_ref())
    }
}

impl From<TagName> for Revision {
    fn from(name: TagName) -> Self {
        Self(name.full_ref())
    }
}

/// Commits reachable from one revision but not from another.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RevisionRange {
    pub from: Revision,
    pub to: Revision,
    /// `from...to`: commits of either side since their merge base.
    #[serde(default)]
    pub symmetric: bool,
}

impl fmt::Display for RevisionRange {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let dots = if self.symmetric { "..." } else { ".." };
        write!(f, "{}{dots}{}", self.from, self.to)
    }
}

/// `..` outside of a `{...}` group and of a `:/text` search or `rev:path` suffix.
fn has_range(revision: &str) -> bool {
    let mut depth = 0_u32;
    let mut previous = ' ';
    for c in revision.chars() {
        match c {
            '{' => depth += 1,
            '}' => depth = depth.saturating_sub(1),
            ':' if depth == 0 => return false,
            '.' if depth == 0 && previous == '.' => return true,
            _ => {}
        }
        previous = c;
    }
    // `rev^@`, `rev^!` and `rev^-` stand for several commits too.
    revision.ends_with("^@") || revision.ends_with("^!") || revision.contains("^-")
}

/// The rules of `git check-ref-format --allow-onelevel`, plus the refusal of a leading dash.
fn check_ref_name(name: &str) -> std::result::Result<(), &'static str> {
    if name.is_empty() {
        return Err("it is empty");
    }
    if name.starts_with('-') {
        return Err("it cannot start with '-'");
    }
    if name == "@" {
        return Err("this name is reserved");
    }
    if name.contains("..") {
        return Err("it cannot contain '..'");
    }
    if name.contains("@{") {
        return Err("it cannot contain '@{'");
    }
    if name.ends_with('.') {
        return Err("it cannot end with '.'");
    }
    if name
        .chars()
        .any(|c| c.is_ascii_control() || " ~^:?*[\\".contains(c))
    {
        return Err("it cannot contain spaces or any of ~ ^ : ? * [ \\");
    }
    for component in name.split('/') {
        if component.is_empty() {
            return Err("it cannot start or end with '/', nor contain '//'");
        }
        if component.starts_with('.') {
            return Err("no part of it can start with '.'");
        }
        if component.ends_with(".lock") {
            return Err("no part of it can end with '.lock'");
        }
    }
    Ok(())
}

/// Checks free text given to an option as `--option=value`. Dashes are harmless there.
pub fn no_nul<'a>(what: &str, value: &'a str) -> Result<&'a str> {
    if value.contains('\0') {
        return Err(GitError::invalid(format!(
            "{what} contains a NUL character"
        )));
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn revisions() {
        for ok in [
            "HEAD",
            "HEAD~2",
            "HEAD^{/fix bug}",
            "main@{2 days ago}",
            ":/a..b",
            "v1^{}",
            "HEAD:a/../b",
            "é",
            "HEAD^2",
        ] {
            assert!(Revision::new(ok).is_ok(), "{ok}");
        }
        for bad in [
            "",
            "-x",
            "--output=/tmp/x",
            "a..b",
            "a...b",
            "^a",
            "a\nb",
            "a\0",
            "HEAD^@",
            "HEAD^!",
            "HEAD^-1",
        ] {
            assert!(Revision::new(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn urls() {
        assert!(RemoteUrl::new("git@github.com:a/b.git").is_ok());
        assert!(RemoteUrl::new("/srv/some repo").is_ok());
        assert!(RemoteUrl::new("--upload-pack=touch x").is_err());
        assert!(RemoteUrl::new("ext::sh -c 'touch x'").is_err());
    }

    #[test]
    fn deserialisation_validates() {
        assert!(serde_json::from_str::<BranchName>("\"feat/x\"").is_ok());
        assert!(serde_json::from_str::<BranchName>("\"--force\"").is_err());
    }
}
