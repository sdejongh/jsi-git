//! The git engine of JSI Git: runs the git binary, parses its output, implements operations.
//!
//! See `docs/ARCHITECTURE.md`, "Adding a domain module", before extending it.

pub mod bisect;
pub mod blame;
pub mod branch;
pub mod bundle;
pub mod clone;
pub mod commit;
pub mod config;
pub mod conflict;
pub mod diff;
pub mod error;
pub mod file_ops;
pub mod files;
pub mod graph;
pub mod history;
pub mod hooks;
pub mod ignore;
pub mod interop;
pub mod lfs;
pub mod log;
pub mod maint;
pub mod merge;
mod message;
pub mod notes;
pub mod outcome;
mod parse;
pub mod patch;
pub mod path;
pub mod pick;
pub mod plumbing;
pub mod rebase;
pub mod reflog;
pub mod refs;
pub mod remote;
pub mod replace;
pub mod repo;
pub mod reset;
pub mod rewrite;
pub mod runner;
pub mod search;
pub mod sparse;
pub mod stage;
pub mod stash;
pub mod status;
pub mod submodule;
pub mod subtree;
pub mod sync;
mod system;
pub mod tag;
#[cfg(feature = "testkit")]
pub mod testkit;
pub mod text;
pub mod undo;
pub mod unopened;
pub mod validate;
pub mod worktree;

pub use error::{GitError, GitErrorKind, Result};
pub use path::RepoPath;
pub use runner::Git;
