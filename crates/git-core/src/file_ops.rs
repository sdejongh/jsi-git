//! Renaming and removing tracked files, and the flags of the index.
//!
//! **Destructive**: [`rename_path`] and [`remove_paths`] with `force` lose work. The caller takes a
//! restore point first.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, Result},
    parse::split_once,
    path::RepoPath,
    runner::Git,
};

/// Renames or moves a tracked file or directory, creating the destination directory if needed.
/// **Destructive** with `force`, which overwrites an existing destination.
pub async fn rename_path(git: &Git, from: &RepoPath, to: &RepoPath, force: bool) -> Result<()> {
    // `git mv` does not create directories.
    if let Some(parent) = to.under(git.cwd())?.parent() {
        std::fs::create_dir_all(parent)?;
    }
    git.write("mv")
        .arg_if(force, "--force")
        .paths([from, to])
        .run()
        .await?;
    Ok(())
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct RemoveOptions {
    /// Stops tracking the files and leaves them on disk.
    #[ts(as = "Option<_>", optional)]
    pub keep_files: bool,
    /// Removes directories with their content.
    #[ts(as = "Option<_>", optional)]
    pub recursive: bool,
    /// Even if they have changes that are not committed.
    #[ts(as = "Option<_>", optional)]
    pub force: bool,
}

/// Removes tracked files. **Destructive** with `force`.
pub async fn remove_paths(git: &Git, paths: &[RepoPath], options: &RemoveOptions) -> Result<()> {
    if paths.is_empty() {
        return Ok(());
    }
    git.write("rm")
        .arg("--quiet")
        .arg_if(options.keep_files, "--cached")
        .arg_if(options.recursive, "-r")
        .arg_if(options.force, "--force")
        .paths_from_stdin(paths)
        .run()
        .await?;
    Ok(())
}

/// Records that untracked files will be added, so that their content shows as not staged.
pub async fn intent_to_add(git: &Git, paths: &[RepoPath]) -> Result<()> {
    if paths.is_empty() {
        return Ok(());
    }
    git.write("add")
        .arg("--intent-to-add")
        .paths_from_stdin(paths)
        .run()
        .await?;
    Ok(())
}

/// Tells git to not look for changes in tracked files, as a speed up.
pub async fn set_assume_unchanged(git: &Git, paths: &[RepoPath], on: bool) -> Result<()> {
    update_index(
        git,
        paths,
        if on {
            "--assume-unchanged"
        } else {
            "--no-assume-unchanged"
        },
    )
    .await
}

/// Tells git to leave the worktree copy of tracked files alone, for local changes to keep.
pub async fn set_skip_worktree(git: &Git, paths: &[RepoPath], on: bool) -> Result<()> {
    update_index(
        git,
        paths,
        if on {
            "--skip-worktree"
        } else {
            "--no-skip-worktree"
        },
    )
    .await
}

async fn update_index(git: &Git, paths: &[RepoPath], flag: &str) -> Result<()> {
    if paths.is_empty() {
        return Ok(());
    }
    let mut input = Vec::new();
    for path in paths {
        input.extend_from_slice(path.as_bytes());
        input.push(0);
    }
    git.write("update-index")
        // `--stdin` must come last.
        .args([flag, "-z", "--stdin"])
        .stdin(input)
        .run()
        .await?;
    Ok(())
}

/// A tracked file with a flag that hides its changes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct IndexFlags {
    pub path: RepoPath,
    pub assume_unchanged: bool,
    pub skip_worktree: bool,
}

/// The files marked assume-unchanged or skip-worktree. They do not appear in the status.
pub async fn flagged_files(git: &Git) -> Result<Vec<IndexFlags>> {
    let output = git.read("ls-files").args(["-v", "-z"]).run().await?;
    let mut files = Vec::new();
    for entry in output.nul_fields() {
        // `<tag> <path>`: a lower case tag means assume-unchanged, `S` means skip-worktree.
        let Some((&[tag], path)) = split_once(entry, b' ') else {
            return Err(GitError::parse("the index", entry.escape_ascii()));
        };
        let assume_unchanged = tag.is_ascii_lowercase();
        let skip_worktree = tag.eq_ignore_ascii_case(&b's');
        if assume_unchanged || skip_worktree {
            files.push(IndexFlags {
                path: RepoPath::from_git(path),
                assume_unchanged,
                skip_worktree,
            });
        }
    }
    Ok(files)
}

/// The files in conflict, by path.
pub async fn unmerged_paths(git: &Git) -> Result<Vec<RepoPath>> {
    let output = git
        .read("ls-files")
        .args(["--unmerged", "-z"])
        .run()
        .await?;
    let mut paths: Vec<RepoPath> = Vec::new();
    for entry in output.nul_fields() {
        // `<mode> <id> <stage>\t<path>`, once per side.
        let (_, path) = split_once(entry, b'\t')
            .ok_or_else(|| GitError::parse("the index", entry.escape_ascii()))?;
        let path = RepoPath::from_git(path);
        if paths.last() != Some(&path) {
            paths.push(path);
        }
    }
    Ok(paths)
}
