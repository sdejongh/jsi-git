//! The git engine of JSI Git: runs the git binary, parses its output, implements operations.
//!
//! See `docs/ARCHITECTURE.md`, "Adding a domain module", before extending it.

pub mod commit;
pub mod conflict;
pub mod diff;
pub mod error;
pub mod graph;
pub mod log;
pub mod merge;
mod message;
pub mod outcome;
mod parse;
pub mod path;
pub mod pick;
pub mod rebase;
pub mod refs;
pub mod repo;
pub mod runner;
pub mod stage;
pub mod status;
#[cfg(feature = "testkit")]
pub mod testkit;
pub mod text;
pub mod validate;

pub use error::{GitError, GitErrorKind, Result};
pub use path::RepoPath;
pub use runner::Git;
