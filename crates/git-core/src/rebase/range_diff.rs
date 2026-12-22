//! Comparing two versions of a series of commits.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, Result},
    runner::Git,
    validate::RevisionRange,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum RangeDiffStatus {
    Unchanged,
    /// The changes or the message differ.
    Modified,
    Removed,
    Added,
}

/// A commit in one of the series.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RangeDiffCommit {
    /// Position in the series, from 1.
    pub position: u32,
    pub oid: String,
}

/// A commit in the old series, its new version, or both.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RangeDiffEntry {
    pub status: RangeDiffStatus,
    pub old: Option<RangeDiffCommit>,
    pub new: Option<RangeDiffCommit>,
    pub subject: String,
    /// The difference between both patches, for a modified commit. The first character of a line
    /// tells whether the line was added to or removed from the patch, and the second is that of
    /// the patch itself.
    pub diff: String,
}

/// Compares two versions of a series, such as `main..ORIG_HEAD` and `main..HEAD` after a rebase.
/// Merges are ignored.
pub async fn range_diff(
    git: &Git,
    old: &RevisionRange,
    new: &RevisionRange,
) -> Result<Vec<RangeDiffEntry>> {
    let output = git
        .read("range-diff")
        .args([
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--no-notes",
            "--abbrev=64",
        ])
        .revs([old.to_string(), new.to_string()])
        .paths([])
        .run()
        .await?;
    parse(&output.text())
}

fn parse(output: &str) -> Result<Vec<RangeDiffEntry>> {
    let mut entries: Vec<RangeDiffEntry> = Vec::new();
    for line in output.split('\n') {
        // The differences are indented.
        if let Some(line) = line.strip_prefix("    ")
            && let Some(entry) = entries.last_mut()
        {
            entry.diff.push_str(line);
            entry.diff.push('\n');
        } else if let Some(entry) = parse_header(line.trim_start()) {
            entries.push(entry);
        } else if !line.is_empty() {
            return Err(GitError::parse("the range-diff", line));
        }
    }
    Ok(entries)
}

/// Parses `1:  <id> ! 2:  <id> <subject>`, where a missing side is `-:  ------`.
fn parse_header(line: &str) -> Option<RangeDiffEntry> {
    fn side(text: &str) -> Option<(Option<RangeDiffCommit>, &str)> {
        let (position, rest) = text.trim_start().split_once(':')?;
        let rest = rest.trim_start();
        let (oid, rest) = rest.split_once(' ').unwrap_or((rest, ""));
        if position == "-" {
            return oid.bytes().all(|b| b == b'-').then_some((None, rest));
        }
        let position = position.parse().ok()?;
        let is_id = oid.len() >= 40 && oid.bytes().all(|b| b.is_ascii_hexdigit());
        let oid = oid.to_owned();
        is_id.then_some((Some(RangeDiffCommit { position, oid }), rest))
    }
    let (old, rest) = side(line)?;
    let status = match rest.get(..1)? {
        "=" => RangeDiffStatus::Unchanged,
        "!" => RangeDiffStatus::Modified,
        "<" => RangeDiffStatus::Removed,
        ">" => RangeDiffStatus::Added,
        _ => return None,
    };
    let (new, subject) = side(&rest[1..])?;
    Some(RangeDiffEntry {
        status,
        old,
        new,
        subject: subject.to_owned(),
        diff: String::new(),
    })
}
