//! The git engine of JSI Git: runs the git binary, parses its output, implements operations.
//!
//! See `docs/ARCHITECTURE.md`, "Adding a domain module", before extending it.

pub mod branch;
pub mod clone;
pub mod diff;
pub mod error;
pub mod file_ops;
pub mod graph;
pub mod ignore;
pub mod log;
mod parse;
pub mod path;
pub mod refs;
pub mod remote;
pub mod repo;
pub mod reset;
pub mod rewrite;
pub mod runner;
pub mod stage;
pub mod stash;
pub mod status;
pub mod sync;
pub mod tag;
#[cfg(feature = "testkit")]
pub mod testkit;
pub mod text;
pub mod validate;

pub use error::{GitError, GitErrorKind, Result};
pub use path::RepoPath;
pub use runner::Git;
