//! Git remote URL parsing and platform guessing.

use serde::{Deserialize, Serialize};
use ts_rs::TS;
use url::Url;

use crate::model::{PlatformKind, RepoRef};

/// Transport used by a remote URL.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "forge/")]
pub enum Transport {
    Https,
    Http,
    Ssh,
    Git,
}

/// A repository designated by a git remote URL.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "forge/")]
pub struct RemoteRepository {
    pub transport: Transport,
    /// Lower-cased host name, without port.
    pub host: String,
    pub port: Option<u16>,
    /// Owner, or the full group path for nested GitLab groups.
    pub owner: String,
    pub name: String,
}

impl RemoteRepository {
    pub fn repo_ref(&self) -> RepoRef {
        RepoRef::new(&self.owner, &self.name)
    }

    /// Best guess of the web address of the server. An SSH port is not a web port.
    pub fn web_url(&self) -> String {
        let scheme = match self.transport {
            Transport::Http => "http",
            _ => "https",
        };
        match (self.transport, self.port) {
            (Transport::Http | Transport::Https, Some(port)) => {
                format!("{scheme}://{}:{port}", self.host)
            }
            _ => format!("{scheme}://{}", self.host),
        }
    }

    /// The repository on the server at `web_url`, or `None` if the remote is on
    /// another host. Handles servers installed under a sub-path.
    pub fn relative_to(&self, web_url: &str) -> Option<RepoRef> {
        let base = Url::parse(web_url).ok()?;
        if !base.host_str()?.eq_ignore_ascii_case(&self.host) {
            return None;
        }
        let prefix = base.path().trim_matches('/');
        let over_http = matches!(self.transport, Transport::Http | Transport::Https);
        // Two servers can share a machine.
        if over_http && self.port != base.port() {
            return None;
        }
        if prefix.is_empty() || !over_http {
            return Some(self.repo_ref());
        }
        let owner = self.owner.strip_prefix(prefix)?.strip_prefix('/')?;
        Some(RepoRef::new(owner, &self.name))
    }
}

/// Parses `https://`, `ssh://`, `git://` and scp-like (`git@host:owner/repo`)
/// remote URLs. Returns `None` for local paths and anything else.
pub fn parse_remote_url(remote: &str) -> Option<RemoteRepository> {
    let remote = remote.trim();
    let (transport, host, port, path) = if remote.contains("://") {
        let url = Url::parse(remote).ok()?;
        let transport = match url.scheme() {
            "https" => Transport::Https,
            "http" => Transport::Http,
            "ssh" | "git+ssh" | "ssh+git" => Transport::Ssh,
            "git" => Transport::Git,
            _ => return None,
        };
        let path = url.path().to_owned();
        (transport, url.host_str()?.to_owned(), url.port(), path)
    } else {
        // scp-like: [user@]host:path. A slash before the colon means a local path.
        let (authority, path) = remote.split_once(':')?;
        if authority.contains(['/', '\\']) {
            return None;
        }
        let host = authority
            .rsplit_once('@')
            .map_or(authority, |(_, host)| host);
        // A single letter is a Windows drive.
        if host.len() < 2 {
            return None;
        }
        (Transport::Ssh, host.to_owned(), None, path.to_owned())
    };

    let mut host = host.to_ascii_lowercase();
    let mut port = port;
    // Alternative SSH endpoints of the public services.
    let alias = match host.as_str() {
        "ssh.github.com" => Some("github.com"),
        "altssh.gitlab.com" => Some("gitlab.com"),
        _ => None,
    };
    if let Some(alias) = alias {
        host = alias.to_owned();
        port = None;
    }

    let path = path.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let (owner, name) = path.rsplit_once('/')?;
    let owner = owner.trim_start_matches('~');
    let valid = |segment: &str| !segment.is_empty() && segment != "." && segment != "..";
    if host.is_empty() || !valid(name) || !owner.split('/').all(valid) {
        return None;
    }
    Some(RemoteRepository {
        transport,
        host,
        port,
        owner: owner.to_owned(),
        name: name.to_owned(),
    })
}

/// Guesses the platform from the host name alone. See
/// [`detect_platform`](crate::detect_platform) to ask the server instead.
pub fn guess_platform(host: &str) -> Option<PlatformKind> {
    let host = host.to_ascii_lowercase();
    match host.as_str() {
        "github.com" | "ssh.github.com" => Some(PlatformKind::GitHub),
        "gitlab.com" | "altssh.gitlab.com" => Some(PlatformKind::GitLab),
        "codeberg.org" => Some(PlatformKind::Forgejo),
        "gitea.com" => Some(PlatformKind::Gitea),
        _ if host.ends_with(".ghe.com") => Some(PlatformKind::GitHub),
        _ if host.starts_with("github.") => Some(PlatformKind::GitHub),
        _ if host.starts_with("gitlab.") => Some(PlatformKind::GitLab),
        _ if host.starts_with("gitea.") => Some(PlatformKind::Gitea),
        _ if host.starts_with("forgejo.") => Some(PlatformKind::Forgejo),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parsed(url: &str) -> (Transport, String, Option<u16>, String, String) {
        let r = parse_remote_url(url).unwrap_or_else(|| panic!("not parsed: {url}"));
        (r.transport, r.host, r.port, r.owner, r.name)
    }

    #[test]
    fn parses_every_form() {
        let cases = [
            (
                "https://github.com/rust-lang/cargo.git",
                Transport::Https,
                "github.com",
                None,
                "rust-lang",
                "cargo",
            ),
            (
                "https://user:pw@GitHub.com/o/r/",
                Transport::Https,
                "github.com",
                None,
                "o",
                "r",
            ),
            (
                "http://git.lan:3000/o/r",
                Transport::Http,
                "git.lan",
                Some(3000),
                "o",
                "r",
            ),
            (
                "git@github.com:o/r.git",
                Transport::Ssh,
                "github.com",
                None,
                "o",
                "r",
            ),
            (
                "github.com:o/r",
                Transport::Ssh,
                "github.com",
                None,
                "o",
                "r",
            ),
            (
                "ssh://git@git.example.org:2222/o/r.git",
                Transport::Ssh,
                "git.example.org",
                Some(2222),
                "o",
                "r",
            ),
            (
                "ssh://git@ssh.github.com:443/o/r.git",
                Transport::Ssh,
                "github.com",
                None,
                "o",
                "r",
            ),
            (
                "git@gitlab.com:group/sub/deeper/r.git",
                Transport::Ssh,
                "gitlab.com",
                None,
                "group/sub/deeper",
                "r",
            ),
            (
                "git://codeberg.org/o/r",
                Transport::Git,
                "codeberg.org",
                None,
                "o",
                "r",
            ),
        ];
        for (url, transport, host, port, owner, name) in cases {
            assert_eq!(
                parsed(url),
                (transport, host.into(), port, owner.into(), name.into()),
                "{url}"
            );
        }
    }

    #[test]
    fn rejects_local_paths_and_incomplete_urls() {
        for url in [
            "/srv/git/repo.git",
            "../repo",
            "C:\\repos\\project",
            "C:/repos/project",
            "file:///srv/git/o/r.git",
            "https://github.com/onlyowner",
            "git@host:repo",
            "./a:b/c",
            "",
        ] {
            assert_eq!(parse_remote_url(url), None, "{url}");
        }
    }

    #[test]
    fn web_url_ignores_the_ssh_port() {
        let ssh = parse_remote_url("ssh://git@h.example:2222/o/r").unwrap();
        assert_eq!(ssh.web_url(), "https://h.example");
        let http = parse_remote_url("http://h.example:3000/o/r").unwrap();
        assert_eq!(http.web_url(), "http://h.example:3000");
    }

    #[test]
    fn strips_the_sub_path_of_the_server() {
        let remote = parse_remote_url("https://h.example/gitlab/group/r.git").unwrap();
        assert_eq!(
            remote.relative_to("https://h.example/gitlab/"),
            Some(RepoRef::new("group", "r"))
        );
        assert_eq!(remote.relative_to("https://other.example"), None);
        assert_eq!(remote.relative_to("https://h.example:8443/gitlab"), None);
    }

    #[test]
    fn guesses_well_known_hosts() {
        assert_eq!(guess_platform("GitHub.com"), Some(PlatformKind::GitHub));
        assert_eq!(guess_platform("codeberg.org"), Some(PlatformKind::Forgejo));
        assert_eq!(
            guess_platform("gitlab.gnome.org"),
            Some(PlatformKind::GitLab)
        );
        assert_eq!(guess_platform("git.example.org"), None);
    }
}
