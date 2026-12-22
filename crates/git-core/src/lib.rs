//! The git engine of JSI Git: runs the git binary, parses its output, implements operations.
//!
//! See `docs/ARCHITECTURE.md`, "Adding a domain module", before extending it.

pub mod bundle;
pub mod config;
pub mod diff;
pub mod error;
pub mod graph;
pub mod hooks;
pub mod interop;
pub mod log;
pub mod maint;
pub mod notes;
mod parse;
pub mod patch;
pub mod path;
pub mod plumbing;
pub mod refs;
pub mod replace;
pub mod repo;
pub mod runner;
pub mod sparse;
pub mod stage;
pub mod status;
mod system;
#[cfg(feature = "testkit")]
pub mod testkit;
pub mod text;
pub mod validate;

pub use error::{GitError, GitErrorKind, Result};
pub use path::RepoPath;
pub use runner::Git;
