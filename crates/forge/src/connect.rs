//! Client construction and server detection.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;
use url::Url;

use crate::auth::Credential;
use crate::error::{ForgeError, Result};
use crate::forge::Forge;
use crate::gitea::Gitea;
use crate::github::GitHub;
use crate::gitlab::GitLab;
use crate::http::{build_client, parse_base_url, transport_error};
use crate::model::PlatformKind;

/// The server of an account.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "forge/")]
pub struct ForgeConfig {
    pub kind: PlatformKind,
    /// Address of the web interface, such as `https://github.com` or
    /// `https://git.example.org/gitlab`.
    pub web_url: String,
    /// Overrides the API address derived from `web_url`.
    #[serde(default)]
    pub api_url: Option<String>,
    /// Allows sending the token over plain HTTP to a remote server.
    #[serde(default)]
    pub allow_insecure_http: bool,
}

impl ForgeConfig {
    pub fn new(kind: PlatformKind, web_url: impl Into<String>) -> Self {
        Self {
            kind,
            web_url: web_url.into(),
            api_url: None,
            allow_insecure_http: false,
        }
    }

    /// The base URL of the API.
    pub fn api_base(&self) -> Result<Url> {
        if let Some(api) = &self.api_url {
            return parse_base_url(api, self.allow_insecure_http);
        }
        let mut url = parse_base_url(&self.web_url, self.allow_insecure_http)?;
        let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
        let segments: &[&str] = match self.kind {
            PlatformKind::GitHub
                if host == "github.com"
                    || host == "www.github.com"
                    || host.ends_with(".ghe.com") =>
            {
                let host = host.trim_start_matches("www.");
                url.set_host(Some(&format!("api.{host}")))
                    .map_err(|_| ForgeError::config("invalid server URL"))?;
                &[]
            }
            PlatformKind::GitHub => &["api", "v3"],
            PlatformKind::GitLab => &["api", "v4"],
            PlatformKind::Gitea | PlatformKind::Forgejo => &["api", "v1"],
        };
        if let Ok(mut path) = url.path_segments_mut() {
            path.pop_if_empty().extend(segments);
        }
        Ok(url)
    }
}

/// Creates a client. No request is made: call `current_user` to validate the token.
pub fn connect(config: &ForgeConfig, credential: Credential) -> Result<Box<dyn Forge>> {
    let base = config.api_base()?;
    Ok(match config.kind {
        PlatformKind::GitHub => Box::new(GitHub::new(base, credential)?),
        PlatformKind::Gitea => Box::new(Gitea::new(base, false, credential)?),
        PlatformKind::Forgejo => Box::new(Gitea::new(base, true, credential)?),
        PlatformKind::GitLab => Box::new(GitLab::new(base, credential)?),
    })
}

/// Asks a server which platform it runs, without sending any credential.
/// Returns `None` if it is not recognised (or hides its version from strangers).
pub async fn detect_platform(
    web_url: &str,
    allow_insecure_http: bool,
) -> Result<Option<PlatformKind>> {
    let base = parse_base_url(web_url, allow_insecure_http)?;
    let client = build_client(&base)?;
    let probes: [(&[&str], PlatformKind); 4] = [
        (&["api", "forgejo", "v1", "version"], PlatformKind::Forgejo),
        (&["api", "v1", "version"], PlatformKind::Gitea),
        (&["api", "v4", "version"], PlatformKind::GitLab),
        (&["api", "v3", "meta"], PlatformKind::GitHub),
    ];
    for (segments, kind) in probes {
        let mut url = base.clone();
        if let Ok(mut path) = url.path_segments_mut() {
            path.pop_if_empty().extend(segments);
        }
        let response = client.get(url).send().await.map_err(transport_error)?;
        let status = response.status().as_u16();
        let github = response.headers().contains_key("x-github-request-id");
        let body = response.bytes().await.map_err(transport_error)?;
        let json: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
        let recognised = match kind {
            PlatformKind::Forgejo | PlatformKind::Gitea => {
                status == 200 && json.get("version").is_some()
            }
            // GitLab only tells its version to signed-in users.
            PlatformKind::GitLab => {
                (status == 200 && json.get("version").is_some())
                    || (status == 401 && json.get("message").is_some())
            }
            PlatformKind::GitHub => github,
        };
        if recognised {
            return Ok(Some(kind));
        }
    }
    Ok(None)
}
