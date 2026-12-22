//! The git engine of JSI Git: runs the git binary, parses its output, implements operations.
//!
//! See `docs/ARCHITECTURE.md`, "Adding a domain module", before extending it.

pub mod error;
pub mod path;
pub mod runner;
#[cfg(feature = "testkit")]
pub mod testkit;
pub mod text;
pub mod undo;
pub mod validate;

pub use error::{GitError, GitErrorKind, Result};
pub use path::RepoPath;
pub use runner::Git;
