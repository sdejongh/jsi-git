//! Partial checkouts and partial histories: sparse checkout, `backfill` of a partial clone, and
//! deepening a shallow clone.
//!
//! [`set`], [`add`], [`reapply`] and [`disable`] add and remove files of the worktree. Git keeps the
//! files with local changes, and they run the configured smudge filters. [`backfill`] and
//! [`deepen`] contact the remote, with the programs configured for it.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, Result},
    repo,
    runner::{Cmd, Feature, Git},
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

/// Keeps only the given directories or patterns in the worktree, enabling sparse checkout. In cone
/// mode, the files at the root always stay.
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
