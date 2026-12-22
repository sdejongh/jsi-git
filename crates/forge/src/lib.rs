//! Clients for git hosting platforms: GitHub (and Enterprise Server), GitLab,
//! Gitea and Forgejo, behind the [`Forge`] trait.

mod auth;
mod error;
mod forge;
mod http;
pub mod model;
mod remote;

pub use auth::{Credential, Secret};
pub use error::{ForgeError, Result};
pub use forge::Forge;
pub use model::*;
pub use remote::{RemoteRepository, Transport, guess_platform, parse_remote_url};
