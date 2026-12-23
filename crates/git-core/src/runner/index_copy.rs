//! A private copy of the index, for the reads that would otherwise take its lock.
//!
//! `GIT_OPTIONAL_LOCKS=0` only stops `status` from saving the refreshed index. `diff` against the
//! worktree (`diff.autoRefreshIndex`), `describe --dirty` and `git lfs status` (which runs
//! `update-index --refresh`) lock and write it all the same: the user's own `git commit` in a
//! terminal would then fail on `index.lock`. Given a copy, they lock and write that one.

use std::{fs, io, path::Path};

use tempfile::TempDir;

use super::Git;
use crate::{error::Result, path::os_string_from_bytes};

impl Git {
    /// The same handle on a copy of the index, which lives as long as the returned directory.
    pub(crate) async fn with_index_copy(&self) -> Result<(Self, TempDir)> {
        let mut index = self
            .read("rev-parse")
            .args(["--git-path", "index"])
            .run()
            .await?
            .stdout;
        if index.ends_with(b"\n") {
            index.pop();
        }
        let directory = tempfile::Builder::new().prefix("jsi-git-").tempdir()?;
        let copy = directory.path().join("index");
        match copy_file(&self.cwd().join(os_string_from_bytes(index)?), &copy) {
            Ok(()) => {}
            // Nothing was ever staged: git reads a missing index as an empty one.
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        Ok((self.with_env("GIT_INDEX_FILE", &copy), directory))
    }
}

/// Keeps the date of the original: git compares it with those recorded in the index to know which
/// entries it can trust. With a later one, a file modified just after it was staged would seem
/// unmodified.
fn copy_file(from: &Path, to: &Path) -> io::Result<()> {
    // Date and content of the same file, even if git replaces the index meanwhile.
    let mut source = fs::File::open(from)?;
    let modified = source.metadata()?.modified()?;
    let mut target = fs::File::create(to)?;
    io::copy(&mut source, &mut target)?;
    target.set_modified(modified)
}
