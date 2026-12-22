//! Bundles: refs and their objects in one file, to carry history without a server.
//!
//! To clone from a bundle, clone its path like any other repository. [`create`] writes the given
//! file, replacing it.

use std::{
    fs::File,
    io::{BufRead, BufReader},
    path::Path,
};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, Result},
    runner::Git,
    system, text,
    validate::{FullRefName, Revision, no_nul},
};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct BundleContent {
    /// Every branch, tag and other ref, and HEAD. Restore points are left out.
    #[ts(as = "Option<_>", optional)]
    pub all: bool,
    /// Branches or tags to include. A bundle needs names: a bare commit id is refused by git.
    #[ts(as = "Option<_>", optional)]
    pub include: Vec<Revision>,
    /// History the receiver already has.
    #[ts(as = "Option<_>", optional)]
    pub exclude: Vec<Revision>,
    /// Only commits after this date, in any syntax git accepts.
    pub since: Option<String>,
}

pub async fn create(git: &Git, file: &Path, content: &BundleContent) -> Result<()> {
    system::absolute(file)?;
    if !content.all && content.include.is_empty() {
        return Err(GitError::invalid("there is nothing to put in the bundle"));
    }
    let mut cmd = git
        .write("bundle")
        // The options of `create` come after it, unlike what `progress` does.
        .implicit_progress()
        .args(["create", "--progress"])
        .arg(file);
    if let Some(since) = &content.since {
        cmd = cmd.arg(format!("--since={}", no_nul("the date", since)?));
    }
    if content.all {
        cmd = cmd.args(["--exclude=refs/jsi-git/*", "--all"]);
    }
    cmd.revs(content.include.iter().map(Revision::as_str))
        .revs(content.exclude.iter().map(|rev| format!("^{rev}")))
        .run()
        .await?;
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BundleHead {
    pub oid: String,
    /// Such as `refs/heads/main` or `HEAD`.
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BundleInfo {
    pub heads: Vec<BundleHead>,
    /// Commits the receiving repository must have. None for a complete history.
    pub prerequisites: Vec<String>,
    /// Whether this repository has what the bundle needs.
    pub is_usable: bool,
    /// Why it is not, as git says it.
    pub problem: Option<String>,
}

/// Reads the header of a bundle, and checks that it applies to this repository.
pub async fn verify(git: &Git, file: &Path) -> Result<BundleInfo> {
    system::absolute(file)?;
    let (heads, prerequisites) = read_header(file)?;
    let output = git
        .read("bundle")
        .args(["verify", "--quiet"])
        .arg(file)
        .output()
        .await?;
    Ok(BundleInfo {
        heads,
        prerequisites,
        is_usable: output.success(),
        problem: (!output.success()).then(|| output.stderr.trim().to_owned()),
    })
}

fn read_header(file: &Path) -> Result<(Vec<BundleHead>, Vec<String>)> {
    let mut reader = BufReader::new(File::open(file)?);
    let mut line = Vec::new();
    let mut next = |line: &mut Vec<u8>| -> Result<bool> {
        line.clear();
        let read = reader.read_until(b'\n', line)?;
        if line.last() == Some(&b'\n') {
            line.pop();
        }
        Ok(read > 0)
    };
    let invalid = || GitError::invalid(format!("'{}' is not a bundle", file.display()));
    if !next(&mut line)? || !(line.starts_with(b"# v") && line.ends_with(b"git bundle")) {
        return Err(invalid());
    }
    let mut heads = Vec::new();
    let mut prerequisites = Vec::new();
    // The header ends with an empty line, then comes the pack.
    loop {
        if !next(&mut line)? {
            return Err(invalid());
        }
        if line.is_empty() {
            return Ok((heads, prerequisites));
        }
        let line = text::escape(&line);
        if let Some(rest) = line.strip_prefix('-') {
            let oid = rest.split(' ').next().unwrap_or(rest);
            prerequisites.push(oid.to_owned());
        } else if !line.starts_with('@') {
            let (oid, name) = line.split_once(' ').ok_or_else(invalid)?;
            heads.push(BundleHead {
                oid: oid.to_owned(),
                name: name.to_owned(),
            });
        }
    }
}

/// A ref of a bundle, and the local ref to put it in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BundleRefspec {
    pub source: FullRefName,
    pub destination: FullRefName,
    /// Even if it is not a fast-forward. **Destructive.**
    #[serde(default)]
    pub force: bool,
}

/// Fetches refs from a bundle. With no refspec, only brings the objects of its HEAD.
pub async fn fetch(git: &Git, file: &Path, refspecs: &[BundleRefspec]) -> Result<()> {
    system::absolute(file)?;
    git.write("fetch")
        .progress()
        .rev(file)
        .revs(refspecs.iter().map(|spec| {
            let force = if spec.force { "+" } else { "" };
            format!("{force}{}:{}", spec.source, spec.destination)
        }))
        .run()
        .await?;
    Ok(())
}
