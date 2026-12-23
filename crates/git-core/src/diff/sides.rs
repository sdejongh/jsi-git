//! Both versions of a changed file, for images and other binary files.

use std::fs;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{DiffOptions, DiffTarget, command, comparing, parse_files};
use crate::{
    error::{GitError, Result},
    files::{BlobContent, BlobData, DEFAULT_MAX_BYTES, content, read_blob},
    path::RepoPath,
    runner::Git,
    status::ChangeKind,
};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct SidesOptions {
    /// Per side. 5 MiB by default.
    pub max_bytes: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DiffSides {
    /// `None` if the file did not exist.
    pub old: Option<BlobContent>,
    pub new: Option<BlobContent>,
}

/// The whole content of a file before and after, as [`super::file()`] compares them. For a
/// conflicted file, `old` is our side. Returns `None` if the file has no difference.
///
/// No filter is run: a side stored by LFS is its pointer, except in the worktree.
pub async fn sides(
    git: &Git,
    target: &DiffTarget,
    path: &RepoPath,
    original_path: Option<&RepoPath>,
    options: &SidesOptions,
) -> Result<Option<DiffSides>> {
    let max = options.max_bytes.unwrap_or(DEFAULT_MAX_BYTES);
    let (compared, _index) = comparing(git, target).await?;
    let output = command(&compared, target, &DiffOptions::default())
        .args(["--raw", "-z", "--no-abbrev"])
        .paths(original_path.into_iter().chain([path]))
        .run()
        .await?;
    let change = parse_files(output.nul_fields())?
        .into_iter()
        .find(|file| file.path == *path);
    let Some(change) = change else {
        if *target != DiffTarget::Unstaged || !is_untracked(git, path).await? {
            return Ok(None);
        }
        return Ok(Some(DiffSides {
            old: None,
            new: worktree_file(git, path, max)?,
        }));
    };
    let old_path = change.original_path.as_ref().unwrap_or(path);
    let old = match &change.old_oid {
        _ if change.is_submodule => None,
        Some(oid) => Some(read_blob(git, oid, old_path, max).await?),
        None if change.change == ChangeKind::Unmerged => {
            let ours = git
                .read("rev-parse")
                .args(["--verify", "--quiet"])
                .rev({
                    let mut spec = std::ffi::OsString::from(":2:");
                    spec.push(path.to_os_string()?);
                    spec
                })
                .output()
                .await?;
            match ours.success() {
                true => Some(read_blob(git, &ours.text(), path, max).await?),
                false => None,
            }
        }
        None => None,
    };
    let new = match &change.new_oid {
        _ if change.is_submodule => None,
        Some(oid) => Some(read_blob(git, oid, path, max).await?),
        None if change.change == ChangeKind::Deleted => None,
        // The content of the worktree has no id.
        None => worktree_file(git, path, max)?,
    };
    Ok(Some(DiffSides { old, new }))
}

async fn is_untracked(git: &Git, path: &RepoPath) -> Result<bool> {
    let output = git
        .read("ls-files")
        .args(["-z", "--others"])
        .paths([path])
        .run()
        .await?;
    Ok(output.nul_fields().any(|found| found == path.as_bytes()))
}

/// Reads a file of the worktree, never following a link out of it.
pub(crate) fn worktree_file(git: &Git, path: &RepoPath, max: u32) -> Result<Option<BlobContent>> {
    let full = path.under(git.cwd())?;
    let Ok(metadata) = full.symlink_metadata() else {
        return Ok(None);
    };
    if let Some(parent) = full.parent()
        && !parent
            .canonicalize()?
            .starts_with(git.cwd().canonicalize()?)
    {
        return Err(GitError::invalid(format!(
            "'{}' leads outside the repository",
            path.display()
        )));
    }
    if metadata.is_symlink() {
        // Git stores the target of a link as its content.
        let target = fs::read_link(&full)?;
        let target = target.as_os_str().as_encoded_bytes();
        return Ok(Some(content(None, target, path)));
    }
    if !metadata.is_file() {
        return Ok(None);
    }
    if metadata.len() > u64::from(max) {
        let mut blob = content(None, &[], path);
        blob.size = metadata.len();
        blob.data = BlobData::TooLarge;
        return Ok(Some(blob));
    }
    Ok(Some(content(None, &fs::read(full)?, path)))
}
