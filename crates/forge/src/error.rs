//! Typed, serialisable errors. No variant ever carries a credential.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Everything that can go wrong while talking to a hosting platform.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, thiserror::Error)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export, export_to = "forge/", rename_all_fields = "camelCase")]
pub enum ForgeError {
    /// The token is missing, wrong, expired or revoked.
    #[error("authentication failed: {message}")]
    Unauthorized { message: String },
    /// The token is valid but may not do this.
    #[error("permission denied: {message}")]
    Forbidden {
        message: String,
        /// Scopes that would allow the request, when the platform says so.
        required_scopes: Vec<String>,
    },
    #[error("not found: {message}")]
    NotFound { message: String },
    #[error("rate limit exceeded: {message}")]
    RateLimited {
        message: String,
        /// Unix time in seconds after which requests are accepted again.
        #[ts(type = "number | null")]
        reset_at: Option<u64>,
    },
    #[error("invalid request: {message}")]
    Validation {
        message: String,
        details: Vec<String>,
    },
    /// The request does not fit the current state, such as an unmergeable pull request.
    #[error("conflict: {message}")]
    Conflict { message: String },
    #[error("network error: {message}")]
    Network { message: String },
    #[error("TLS error: {message}")]
    Tls { message: String },
    #[error("unexpected response: {message}")]
    UnexpectedResponse {
        status: Option<u16>,
        message: String,
    },
    /// The platform has no such feature.
    #[error("not supported by this platform: {message}")]
    Unsupported { message: String },
    #[error("invalid configuration: {message}")]
    InvalidConfig { message: String },
}

impl ForgeError {
    pub(crate) fn validation(message: impl Into<String>) -> Self {
        Self::Validation {
            message: message.into(),
            details: Vec::new(),
        }
    }

    pub(crate) fn unsupported(message: impl Into<String>) -> Self {
        Self::Unsupported {
            message: message.into(),
        }
    }

    pub(crate) fn config(message: impl Into<String>) -> Self {
        Self::InvalidConfig {
            message: message.into(),
        }
    }
}

pub type Result<T> = std::result::Result<T, ForgeError>;
