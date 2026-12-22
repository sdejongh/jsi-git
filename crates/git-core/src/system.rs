//! Files and directories outside of what git manages for us: patches, bundles, reports, hooks.

use std::{
    fs,
    path::{Component, Path},
};

use crate::error::{GitError, Result};

/// Refuses relative paths: git would resolve them against the worktree, and one starting with `-`
/// would be read as an option.
pub(crate) fn absolute(path: &Path) -> Result<&Path> {
    if !path.is_absolute() {
        return Err(GitError::invalid(format!(
            "'{}' is not an absolute path",
            path.display()
        )));
    }
    Ok(path)
}

/// Refuses to write `relative` under `root` through a symbolic link, which a repository could use
/// to make the user overwrite a file anywhere.
pub(crate) fn refuse_symlinks(root: &Path, relative: &Path) -> Result<()> {
    let mut current = root.to_owned();
    for component in relative.components() {
        let Component::Normal(name) = component else {
            return Err(GitError::invalid(format!(
                "'{}' is not a path inside the repository",
                relative.display()
            )));
        };
        current.push(name);
        if current
            .symlink_metadata()
            .is_ok_and(|meta| meta.file_type().is_symlink())
        {
            return Err(GitError::invalid(format!(
                "'{}' is a symbolic link",
                current.display()
            )));
        }
    }
    Ok(())
}

/// The content of a file as text, or `None` if there is no file.
pub(crate) fn read_optional(path: &Path) -> Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(content) => Ok(Some(content)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

/// Writes a file, creating its directories.
pub(crate) fn write_file(path: &Path, content: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, content)?;
    Ok(())
}
