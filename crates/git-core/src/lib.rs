//! The git engine of JSI Git: runs the git binary, parses its output, implements operations.
//!
//! See `docs/ARCHITECTURE.md`, "Adding a domain module", before extending it.

pub mod bisect;
pub mod blame;
pub mod diff;
pub mod error;
pub mod files;
pub mod graph;
pub mod history;
pub mod lfs;
pub mod log;
mod parse;
pub mod path;
pub mod reflog;
pub mod refs;
pub mod repo;
pub mod runner;
pub mod search;
pub mod stage;
pub mod status;
pub mod submodule;
pub mod subtree;
#[cfg(feature = "testkit")]
pub mod testkit;
pub mod text;
pub mod validate;
pub mod worktree;

pub use error::{GitError, GitErrorKind, Result};
pub use path::RepoPath;
pub use runner::Git;
