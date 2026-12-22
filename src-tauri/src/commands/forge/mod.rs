//! Hosting platforms: GitHub, GitLab, Gitea and Forgejo.
//!
//! These commands need the network, except `forge_accounts` and `forge_remotes`. Nothing they
//! change on a platform can be undone from here.

pub mod account;
pub mod ci;
pub mod issue;
pub mod pull;
pub mod release;
pub mod repository;
