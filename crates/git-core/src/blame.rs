//! Who last changed each line of a file.

use std::{collections::HashMap, ffi::OsString};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, Result},
    log::Person,
    parse::split_once,
    path::{RepoPath, os_string_from_bytes},
    repo,
    runner::{Cmd, Feature, Git},
    text,
    validate::Revision,
};

/// The customary file listing commits that only reformat code.
pub const IGNORE_REVS_FILE: &str = ".git-blame-ignore-revs";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum CopyDetection {
    /// Lines moved inside the file (`-M`).
    Moves,
    /// Also lines copied from files changed in the same commit (`-C`).
    CopiesInCommit,
    /// Also from any file of the commit that created the file (`-C -C`).
    CopiesAtCreation,
    /// From any file of any commit (`-C -C -C`). Slow.
    CopiesAnywhere,
}

/// Lines from `start` to `end`, from 1, both included.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BlameRange {
    pub start: u32,
    pub end: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct BlameOptions {
    /// The file of the worktree if not given.
    pub revision: Option<Revision>,
    pub range: Option<BlameRange>,
    #[ts(as = "Option<_>", optional)]
    pub ignore_whitespace: bool,
    pub detect: Option<CopyDetection>,
    /// Commits to look through.
    #[ts(as = "Option<_>", optional)]
    pub ignore_revisions: Vec<Revision>,
    /// Looks through the commits of [`IGNORE_REVS_FILE`] too, if the worktree has it.
    #[ts(as = "Option<_>", optional)]
    pub use_ignore_file: bool,
    /// Disregards `blame.ignoreRevsFile`.
    #[ts(as = "Option<_>", optional)]
    pub no_configured_ignores: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BlameCommit {
    /// All zeros for lines that are not committed.
    pub oid: String,
    pub author: Person,
    pub committer: Person,
    pub subject: String,
    /// The history could not be followed further back.
    pub is_boundary: bool,
    pub is_uncommitted: bool,
}

/// The same file in an older commit, to blame again from there.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BlamePrevious {
    pub oid: String,
    pub path: RepoPath,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BlameLine {
    /// Number in the blamed file.
    pub number: u32,
    /// Number in the file of the commit.
    pub original_number: u32,
    /// Without the line ending.
    pub text: String,
    /// Changed by an ignored commit and attributed to an earlier one.
    pub is_ignored: bool,
    /// Changed by an ignored commit, with no earlier commit to attribute it to.
    pub is_unblamable: bool,
}

/// Consecutive lines with the same origin.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BlameHunk {
    /// Index in [`Blame::commits`].
    pub commit: u32,
    /// The path of the file in that commit: it differs for renames and copies.
    pub path: RepoPath,
    pub previous: Option<BlamePrevious>,
    pub lines: Vec<BlameLine>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Blame {
    pub commits: Vec<BlameCommit>,
    pub hunks: Vec<BlameHunk>,
}

pub async fn blame(git: &Git, path: &RepoPath, options: &BlameOptions) -> Result<Blame> {
    let output = command(git, options)
        .await?
        .arg("--porcelain")
        .revs(revision(git, options).await?)
        .paths([path])
        .run()
        .await?;
    let mut blame = parse(&output.stdout)?;
    if !git.supports(Feature::BlameMarks) && ignores_some(git, options).await? {
        // Older versions only mark the lines in the format for humans, before the commit id.
        let output = command(git, options)
            .await?
            .args(["-s", "-l"])
            .revs(revision(git, options).await?)
            .paths([path])
            .run()
            .await?;
        let lines = blame.hunks.iter_mut().flat_map(|hunk| &mut hunk.lines);
        for (line, marked) in lines.zip(output.stdout.split(|byte| *byte == b'\n')) {
            let mut marks = marked
                .iter()
                .take_while(|byte| !byte.is_ascii_alphanumeric());
            line.is_unblamable = marks.clone().any(|mark| *mark == b'*');
            line.is_ignored = marks.any(|mark| *mark == b'?');
        }
    }
    Ok(blame)
}

async fn revision(git: &Git, options: &BlameOptions) -> Result<Option<String>> {
    match &options.revision {
        Some(revision) => repo::resolve(git, revision).await.map(Some),
        None => Ok(None),
    }
}

/// Whether commits can be looked through.
async fn ignores_some(git: &Git, options: &BlameOptions) -> Result<bool> {
    if options.use_ignore_file || !options.ignore_revisions.is_empty() {
        return Ok(true);
    }
    Ok(!options.no_configured_ignores && !configured_ignores(git).await?.is_empty())
}

/// The files of `blame.ignoreRevsFile`.
async fn configured_ignores(git: &Git) -> Result<Vec<OsString>> {
    let output = git
        .read("config")
        .args(["-z", "--type=path", "--get-all", "blame.ignoreRevsFile"])
        .ok_codes(&[0, 1])
        .run()
        .await?;
    output
        .nul_fields()
        .map(|file| os_string_from_bytes(file.to_vec()))
        .collect()
}

/// The command without its output format and what it reads.
async fn command(git: &Git, options: &BlameOptions) -> Result<Cmd> {
    let mut cmd = git
        .read("blame")
        // Text conversion would run a command and show something else than the file.
        .args(["--no-textconv", "--no-progress"])
        .config("blame.markIgnoredLines", "true")
        .config("blame.markUnblamableLines", "true")
        .arg_if(options.ignore_whitespace, "-w");
    cmd = match options.detect {
        None => cmd,
        Some(CopyDetection::Moves) => cmd.arg("-M"),
        Some(CopyDetection::CopiesInCommit) => cmd.args(["-M", "-C"]),
        Some(CopyDetection::CopiesAtCreation) => cmd.args(["-M", "-C", "-C"]),
        Some(CopyDetection::CopiesAnywhere) => cmd.args(["-M", "-C", "-C", "-C"]),
    };
    if let Some(range) = options.range {
        if range.start == 0 || range.end < range.start {
            return Err(GitError::invalid("invalid range of lines"));
        }
        cmd = cmd.arg(format!("-L{},{}", range.start, range.end));
    }
    // Clears the list of the configuration, even if it names a missing file.
    cmd = cmd.arg_if(options.no_configured_ignores, "--no-ignore-revs-file");
    // Recent versions always use this one. It can only be cleared together with the others.
    if git.supports(Feature::BlameDefaultIgnoreFile)
        && !options.use_ignore_file
        && !options.no_configured_ignores
    {
        cmd = cmd.arg("--no-ignore-revs-file");
        for file in configured_ignores(git).await? {
            let mut option = OsString::from("--ignore-revs-file=");
            option.push(file);
            cmd = cmd.arg(option);
        }
    }
    if options.use_ignore_file && git.cwd().join(IGNORE_REVS_FILE).is_file() {
        cmd = cmd.arg(format!("--ignore-revs-file={IGNORE_REVS_FILE}"));
    }
    for revision in &options.ignore_revisions {
        let oid = repo::resolve(git, revision).await?;
        cmd = cmd.arg(format!("--ignore-rev={oid}"));
    }
    Ok(cmd)
}

/// What is known of a commit as the output goes: its details come only the first time.
struct Known {
    index: u32,
    path: RepoPath,
    previous: Option<BlamePrevious>,
}

fn parse(output: &[u8]) -> Result<Blame> {
    let mut blame = Blame::default();
    let mut known: HashMap<Vec<u8>, Known> = HashMap::new();
    let mut lines = output.split(|byte| *byte == b'\n');
    while let Some(header) = lines.next() {
        if header.is_empty() {
            continue;
        }
        let unexpected = || GitError::parse("blame", header.escape_ascii());
        // `<id> <original line> <line> [<lines of the group>]`
        let mut words = header.split(|byte| *byte == b' ');
        let oid = words.next().ok_or_else(unexpected)?;
        let mut number = || {
            words
                .next()
                .and_then(|word| std::str::from_utf8(word).ok()?.parse::<u32>().ok())
        };
        let original_number = number().ok_or_else(unexpected)?;
        let line_number = number().ok_or_else(unexpected)?;
        let starts_group = number().is_some();

        let mut details: HashMap<&[u8], &[u8]> = HashMap::new();
        let mut line = BlameLine {
            number: line_number,
            original_number,
            text: String::new(),
            is_ignored: false,
            is_unblamable: false,
        };
        loop {
            let next = lines.next().ok_or_else(unexpected)?;
            if let Some(content) = next.strip_prefix(b"\t") {
                line.text = text::lossy(content.strip_suffix(b"\r").unwrap_or(content));
                break;
            }
            let (key, value) = split_once(next, b' ').unwrap_or((next, b""));
            match key {
                b"ignored" => line.is_ignored = true,
                b"unblamable" => line.is_unblamable = true,
                _ => {
                    details.insert(key, value);
                }
            }
        }

        let path = details
            .get(&b"filename"[..])
            .map(|path| RepoPath::from_git(unquote(path)));
        let previous = details.get(&b"previous"[..]).and_then(|value| {
            let (oid, path) = split_once(value, b' ')?;
            Some(BlamePrevious {
                oid: text::lossy(oid),
                path: RepoPath::from_git(unquote(path)),
            })
        });
        if !known.contains_key(oid) {
            let person = |who: &str| {
                let get = |suffix: &str| {
                    let key = format!("{who}{suffix}");
                    text::lossy(details.get(key.as_bytes()).copied().unwrap_or_default())
                };
                let zone: i32 = get("-tz").parse().unwrap_or(0);
                Person {
                    name: get(""),
                    email: get("-mail")
                        .trim_start_matches('<')
                        .trim_end_matches('>')
                        .to_owned(),
                    time: get("-time").parse().unwrap_or(0),
                    utc_offset: zone / 100 * 60 + zone % 100,
                }
            };
            let id = text::lossy(oid);
            let index = u32::try_from(blame.commits.len()).map_err(|_| unexpected())?;
            blame.commits.push(BlameCommit {
                author: person("author"),
                committer: person("committer"),
                subject: text::lossy(details.get(&b"summary"[..]).copied().unwrap_or_default()),
                is_boundary: details.contains_key(&b"boundary"[..]),
                is_uncommitted: id.bytes().all(|byte| byte == b'0'),
                oid: id,
            });
            known.insert(
                oid.to_vec(),
                Known {
                    index,
                    path: path.clone().ok_or_else(unexpected)?,
                    previous: previous.clone(),
                },
            );
        }
        let commit = known.get_mut(oid).ok_or_else(unexpected)?;
        // A commit found at several paths repeats them for each group.
        if let Some(path) = path {
            commit.path = path;
            commit.previous = previous;
        }
        match blame.hunks.last_mut() {
            Some(hunk) if !starts_group => hunk.lines.push(line),
            _ => blame.hunks.push(BlameHunk {
                commit: commit.index,
                path: commit.path.clone(),
                previous: commit.previous.clone(),
                lines: vec![line],
            }),
        }
    }
    Ok(blame)
}

/// Undoes the C-style quoting git applies to names with control characters or quotes.
fn unquote(name: &[u8]) -> Vec<u8> {
    let Some(mut rest) = name
        .strip_prefix(b"\"")
        .and_then(|name| name.strip_suffix(b"\""))
    else {
        return name.to_vec();
    };
    let mut out = Vec::with_capacity(rest.len());
    while let Some((&byte, after)) = rest.split_first() {
        rest = after;
        if byte != b'\\' {
            out.push(byte);
            continue;
        }
        let Some((&escape, after)) = rest.split_first() else {
            break;
        };
        rest = after;
        out.push(match escape {
            b'a' => 7,
            b'b' => 8,
            b't' => b'\t',
            b'n' => b'\n',
            b'v' => 11,
            b'f' => 12,
            b'r' => b'\r',
            b'0'..=b'7' if rest.len() >= 2 => {
                let value = [escape, rest[0], rest[1]]
                    .iter()
                    .fold(0_u32, |value, digit| {
                        value * 8 + u32::from(digit.wrapping_sub(b'0'))
                    });
                rest = &rest[2..];
                value as u8
            }
            other => other,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quoted_names() {
        assert_eq!(unquote(b"plain name"), b"plain name");
        assert_eq!(unquote(br#""a\n\"b\\ \303\251""#), "a\n\"b\\ é".as_bytes());
    }
}
