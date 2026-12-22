//! Clients for git hosting platforms: GitHub (and Enterprise Server), GitLab,
//! Gitea and Forgejo, behind the [`Forge`] trait.

mod auth;
mod common;
mod connect;
mod error;
mod forge;
mod gitea;
mod github;
mod gitlab;
mod http;
pub mod model;
mod remote;

pub use auth::{Credential, Secret};
pub use connect::{ForgeConfig, connect, detect_platform};
pub use error::{ForgeError, Result};
pub use forge::Forge;
pub use model::*;
pub use remote::{RemoteRepository, Transport, guess_platform, parse_remote_url};
