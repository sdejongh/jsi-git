//! Ignore rules: adding patterns, and telling which rule ignores a file.

use std::{fs, io::Write as _, path::PathBuf};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, Result},
    parse::Fields,
    path::{RepoPath, os_string_from_bytes},
    runner::Git,
    text,
    validate::checked_string,
};

checked_string!(
    /// One line of an ignore file.
    IgnorePattern,
    "ignore pattern",
    |pattern| {
        if pattern.trim().is_empty() {
            return Err("it is empty");
        }
        if pattern.contains(['\n', '\r', '\0']) {
            return Err("it must be a single line");
        }
        Ok(())
    }
);

impl IgnorePattern {
    /// The pattern that matches exactly this file, relative to the directory of a `.gitignore`
    /// file at the root. Line breaks cannot be written and become `?`.
    pub fn exact(path: &RepoPath) -> Result<Self> {
        let mut pattern = String::from("/");
        let text = text::lossy(path.as_bytes());
        for (index, c) in text.char_indices() {
            match c {
                '*' | '?' | '[' | '\\' => pattern.extend(['\\', c]),
                '\n' | '\r' => pattern.push('?'),
                // Trailing spaces are dropped unless escaped.
                ' ' if text[index..].trim_end_matches(' ').is_empty() => pattern.push_str("\\ "),
                _ => pattern.push(c),
            }
        }
        Self::new(pattern)
    }
}

/// Which file holds the rule.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum IgnoreFile {
    /// A `.gitignore` of the worktree, shared with everyone once committed.
    Gitignore {
        /// The root if not given. Patterns are relative to it.
        #[serde(default)]
        #[ts(optional)]
        directory: Option<RepoPath>,
    },
    /// `.git/info/exclude`: this clone only.
    Exclude,
    /// The file of the user, for all repositories (`core.excludesFile`).
    Global,
}

/// The file that [`add_pattern`] writes to.
pub async fn ignore_file_path(git: &Git, file: &IgnoreFile) -> Result<PathBuf> {
    match file {
        IgnoreFile::Gitignore { directory } => Ok(match directory {
            Some(directory) => directory.under(git.cwd())?,
            None => git.cwd().to_owned(),
        }
        .join(".gitignore")),
        IgnoreFile::Exclude => {
            let output = git
                .read("rev-parse")
                .args(["--path-format=absolute", "--git-path", "info/exclude"])
                .run()
                .await?;
            path_line(output.stdout)
        }
        IgnoreFile::Global => global_file(git).await,
    }
}

async fn global_file(git: &Git) -> Result<PathBuf> {
    let output = git
        .read("config")
        .args(["--null", "--type=path", "--get", "core.excludesFile"])
        .ok_codes(&[0, 1]) // 1: not set
        .run()
        .await?;
    if let Some(value) = output.nul_fields().next().filter(|value| !value.is_empty()) {
        // A relative path is relative to where git runs.
        return Ok(git
            .cwd()
            .join(os_string_from_bytes(value.to_vec()).map(PathBuf::from)?));
    }
    // The variables git itself would see.
    if let Some(config) = git.var("XDG_CONFIG_HOME").filter(|value| !value.is_empty()) {
        return Ok(PathBuf::from(config).join("git").join("ignore"));
    }
    let home = git
        .var("HOME")
        .or_else(|| git.var("USERPROFILE"))
        .ok_or_else(|| GitError::invalid("the home directory is unknown"))?;
    Ok(PathBuf::from(home)
        .join(".config")
        .join("git")
        .join("ignore"))
}

fn path_line(mut bytes: Vec<u8>) -> Result<PathBuf> {
    if bytes.last() == Some(&b'\n') {
        bytes.pop();
    }
    os_string_from_bytes(bytes).map(PathBuf::from)
}

/// Appends a pattern to an ignore file, creating it if needed. Returns `false` if the file already
/// had this exact line.
pub async fn add_pattern(git: &Git, file: &IgnoreFile, pattern: &IgnorePattern) -> Result<bool> {
    let path = ignore_file_path(git, file).await?;
    let content = match fs::read(&path) {
        Ok(content) => content,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(error) => return Err(error.into()),
    };
    let line = pattern.as_str().as_bytes();
    let has_line = content
        .split(|byte| *byte == b'\n')
        .any(|existing| existing.strip_suffix(b"\r").unwrap_or(existing) == line);
    if has_line {
        return Ok(false);
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    // Keep the line endings of the file.
    let ending: &[u8] = if content.windows(2).any(|pair| pair == b"\r\n") {
        b"\r\n"
    } else {
        b"\n"
    };
    let mut addition = Vec::new();
    if !content.is_empty() && !content.ends_with(b"\n") {
        addition.extend_from_slice(ending);
    }
    addition.extend_from_slice(line);
    addition.extend_from_slice(ending);
    fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(&path)?
        .write_all(&addition)?;
    Ok(true)
}

/// The rule that decides whether a file is ignored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct IgnoreRule {
    /// The file holding the rule, as git names it: relative to the root, or absolute.
    pub source: String,
    pub line: u32,
    pub pattern: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct IgnoreExplanation {
    pub path: RepoPath,
    /// Tracked files are never ignored.
    pub ignored: bool,
    /// The last rule that matches. It starts with `!` when it brings the file back.
    pub rule: Option<IgnoreRule>,
}

/// Which rule ignores each path, in the order given.
pub async fn explain(git: &Git, paths: &[RepoPath]) -> Result<Vec<IgnoreExplanation>> {
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    let mut input = Vec::new();
    for path in paths {
        // The prefix keeps a name such as `:x` from being read as pathspec magic.
        input.extend_from_slice(b"./");
        input.extend_from_slice(path.as_bytes());
        input.push(0);
    }
    let output = git
        .read("check-ignore")
        .args(["--verbose", "--non-matching", "-z", "--stdin"])
        .stdin(input)
        .ok_codes(&[0, 1]) // 1: nothing ignored
        .run()
        .await?;
    let mut records = Fields::new("the ignore rules", output.nul_fields());
    let mut found = Vec::with_capacity(paths.len());
    // `<source> <line> <pattern> <path>`, the first three empty when nothing matches.
    for path in paths {
        let source = records.next()?;
        let line = records.next_str()?;
        let pattern = records.next()?;
        records.next()?;
        let rule = (!source.is_empty()).then(|| IgnoreRule {
            source: text::escape(source),
            line: line.parse().unwrap_or(0),
            pattern: text::lossy(pattern),
        });
        found.push(IgnoreExplanation {
            path: path.clone(),
            ignored: rule
                .as_ref()
                .is_some_and(|rule| !rule.pattern.starts_with('!')),
            rule,
        });
    }
    Ok(found)
}
