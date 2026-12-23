//! Which stored secrets an operation may use without asking.
//!
//! A question is only a line of text. A hostile SSH server chooses the text of some of them, and
//! any hook started by git can ask what it wants. So the text alone never opens the vault: the
//! operation says first what it talks to, and only those secrets are released.

use git_core::{Git, GitError, refs, text, validate::RemoteName};

use crate::secrets::{CredentialKind, StoredCredential};

/// What an operation contacts, as its command knows it. Without any, no stored secret is used.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reach {
    /// All the remotes and the submodules.
    Repository,
    /// One remote, and the submodules, which git can fetch or push at the same time.
    Remote(String),
    /// An address that is not the one of a remote.
    Url(String),
}

impl Reach {
    /// `None` when git chooses the remote.
    pub fn remote(name: Option<&RemoteName>) -> Self {
        name.map_or(Self::Repository, |name| Self::Remote(name.to_string()))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Transport {
    Http,
    Https,
    Ssh,
}

/// A server, and how to talk to it.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct Endpoint {
    transport: Transport,
    /// In lowercase. With the port for HTTP, unless it is the default one. Without it for SSH,
    /// whose questions do not tell it.
    host: String,
}

impl Endpoint {
    /// `None` for a folder, and for what never asks for a password.
    pub(crate) fn parse(url: &str) -> Option<Self> {
        let url = url.trim();
        let (transport, authority) = match url.split_once("://") {
            Some((scheme, rest)) => {
                let transport = match &*scheme.to_ascii_lowercase() {
                    "http" => Transport::Http,
                    "https" => Transport::Https,
                    "ssh" | "git+ssh" | "ssh+git" => Transport::Ssh,
                    _ => return None,
                };
                (transport, rest.split(['/', '?', '#']).next()?)
            }
            None => (Transport::Ssh, scp_authority(url)?),
        };
        let host = authority
            .rsplit_once('@')
            .map_or(authority, |(_, host)| host)
            .to_ascii_lowercase();
        let host = match transport {
            Transport::Http => host.strip_suffix(":80").unwrap_or(&host),
            Transport::Https => host.strip_suffix(":443").unwrap_or(&host),
            Transport::Ssh => without_port(&host),
        };
        (!host.is_empty()).then(|| Self {
            transport,
            host: host.to_owned(),
        })
    }

    /// The host to look for in the configuration of ssh.
    pub(crate) fn ssh_host(&self) -> Option<&str> {
        (self.transport == Transport::Ssh).then_some(&*self.host)
    }

    pub(crate) fn ssh(host: &str) -> Self {
        Self {
            transport: Transport::Ssh,
            host: host.to_ascii_lowercase(),
        }
    }
}

/// `me@host` in `me@host:path`, or `None` for a path. The host can be `[::1]` or `[host:22]`.
fn scp_authority(url: &str) -> Option<&str> {
    let start = url
        .find('@')
        .filter(|at| !url[..*at].contains(['/', '\\', ':']))
        .map_or(0, |at| at + 1);
    let host = &url[start..];
    let length = if host.starts_with('[') {
        let end = host.find(']')? + 1;
        host[end..].starts_with(':').then_some(end)?
    } else {
        host.find(':')?
    };
    // A single letter is a Windows drive, and `ext::` starts a program.
    let is_host =
        length > 1 && !host[..length].contains(['/', '\\']) && !host[length..].starts_with("::");
    is_host.then(|| &url[..start + length])
}

fn without_port(host: &str) -> &str {
    let is_port = |port: &str| port.bytes().all(|byte| byte.is_ascii_digit());
    let inside = match host.strip_prefix('[').and_then(|rest| rest.split_once(']')) {
        Some((inside, _)) => inside,
        None => host,
    };
    match inside.split_once(':') {
        // More than one colon: an IPv6 address.
        Some((name, port)) if is_port(port) => name,
        _ => inside,
    }
}

/// The secrets that an operation may use.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Expected {
    pub(crate) endpoints: Vec<Endpoint>,
    /// Private SSH keys, for signatures.
    pub(crate) keys: Vec<String>,
}

impl Expected {
    /// `is_from_git`: whether git itself asks, and not ssh. See [`super::protocol`].
    pub(crate) fn allows(&self, credential: &StoredCredential, is_from_git: bool) -> bool {
        let has = |transport| self.endpoints.iter().any(|end| end.transport == transport);
        match credential.kind {
            CredentialKind::Username | CredentialKind::Password => {
                let Some(asked) = Endpoint::parse(&credential.target) else {
                    return false;
                };
                // An SSH server could ask for the password of an HTTPS remote. Even when no SSH
                // remote is expected: a submodule found on the way can have one.
                let is_consistent = is_from_git == (asked.transport != Transport::Ssh);
                is_consistent && self.endpoints.contains(&asked)
            }
            CredentialKind::Passphrase => {
                !is_from_git && (has(Transport::Ssh) || self.keys.contains(&credential.target))
            }
            // For the app itself. Git never asks for it.
            CredentialKind::AccessToken => false,
        }
    }
}

/// Reads the addresses before the operation starts, after the `insteadOf` settings.
///
/// What cannot be read is not expected: the user is asked.
pub(crate) async fn resolve(git: &Git, reaches: &[Reach]) -> Vec<Endpoint> {
    let mut urls = Vec::new();
    for reach in reaches {
        match reach {
            Reach::Url(url) => urls.extend(rewritten(git, url).await),
            Reach::Remote(name) => {
                urls.extend(remote_urls(git, name).await);
                urls.extend(submodule_urls(git).await);
            }
            Reach::Repository => {
                for remote in refs::remotes(git).await.unwrap_or_default() {
                    urls.extend(remote_urls(git, &remote.name).await);
                }
                urls.extend(submodule_urls(git).await);
            }
        }
    }
    endpoints(&urls)
}

fn endpoints(urls: &[String]) -> Vec<Endpoint> {
    let mut endpoints = Vec::new();
    for endpoint in urls.iter().filter_map(|url| Endpoint::parse(url)) {
        if !endpoints.contains(&endpoint) {
            endpoints.push(endpoint);
        }
    }
    endpoints
}

/// What any command of a repository can need, even without talking to a remote on purpose: the
/// missing objects of a partial clone, and the key that signs.
pub(crate) async fn implicit(git: &Git) -> Expected {
    let mut urls = Vec::new();
    for (key, value) in settings(git, &[], r"^remote\..*\.promisor$").await {
        let name = key
            .strip_prefix("remote.")
            .and_then(|key| key.strip_suffix(".promisor"));
        if let Some(name) = name
            && value != "false"
        {
            urls.extend(remote_urls(git, name).await);
        }
    }
    let mut keys = Vec::new();
    let format = settings(git, &[], r"^gpg\.format$").await;
    if format.last().is_some_and(|(_, value)| value == "ssh") {
        // `~` becomes the home directory.
        let found = settings(git, &["--type=path"], r"^user\.signingkey$").await;
        if let Some((_, key)) = found.into_iter().next_back() {
            // Of the two files of a key, ssh-keygen names the private one.
            keys.push(key.strip_suffix(".pub").unwrap_or(&key).to_owned());
        }
    }
    Expected {
        endpoints: endpoints(&urls),
        keys,
    }
}

async fn lines(command: git_core::runner::Cmd) -> Vec<String> {
    let output = command.run().await;
    output.map_or_else(
        |_: GitError| Vec::new(),
        |output| output.text().lines().map(str::to_owned).collect(),
    )
}

/// `git ls-remote --get-url` contacts nobody.
async fn rewritten(git: &Git, url: &str) -> Vec<String> {
    lines(git.read("ls-remote").arg("--get-url").rev(url)).await
}

async fn remote_urls(git: &Git, name: &str) -> Vec<String> {
    let Ok(name) = RemoteName::new(name) else {
        return Vec::new();
    };
    let get = |push| {
        let command = git.read("remote").args(["get-url", "--all"]);
        lines(command.arg_if(push, "--push").rev(&name))
    };
    let mut urls = get(false).await;
    urls.extend(get(true).await);
    urls
}

/// Those of `.gitmodules` too, for the submodules that are not initialised yet. Relative addresses
/// are on the server of a remote.
async fn submodule_urls(git: &Git) -> Vec<String> {
    const PATTERN: &str = r"^submodule\..*\.url$";
    let mut found = settings(git, &[], PATTERN).await;
    if git.cwd().join(".gitmodules").is_file() {
        found.extend(settings(git, &["--file=.gitmodules"], PATTERN).await);
    }
    let mut servers = Vec::new();
    let mut urls = Vec::new();
    for (_, url) in found {
        // Usually many submodules of one server.
        if let Some(server) = Endpoint::parse(&url)
            && !servers.contains(&server)
        {
            servers.push(server);
            urls.extend(rewritten(git, &url).await);
        }
    }
    urls
}

async fn settings(git: &Git, options: &[&str], pattern: &str) -> Vec<(String, String)> {
    let command = git
        .read("config")
        .arg("--null")
        .args(options)
        .args(["--get-regexp", pattern])
        .ok_codes(&[0, 1]); // 1: no match
    let Ok(output) = command.run().await else {
        return Vec::new();
    };
    output
        .nul_fields()
        .map(|entry| {
            let entry = text::lossy(entry);
            let (key, value) = entry.split_once('\n').unwrap_or((&entry, ""));
            (key.to_owned(), value.to_owned())
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn expected(urls: &[&str]) -> Expected {
        let urls: Vec<String> = urls.iter().map(|url| (*url).to_owned()).collect();
        Expected {
            endpoints: endpoints(&urls),
            keys: Vec::new(),
        }
    }

    fn credential(kind: CredentialKind, target: &str) -> StoredCredential {
        StoredCredential {
            kind,
            target: target.to_owned(),
        }
    }

    #[test]
    fn servers_of_addresses() {
        for (url, host) in [
            ("https://me@GitHub.com:443/a/b", "github.com"),
            ("https://example.com:8443/a", "example.com:8443"),
            ("http://example.com:80", "example.com"),
            ("https://[::1]:8443/a", "[::1]:8443"),
            ("https://example.com?@github.com/", "example.com"),
            ("ssh://git@example.com:2222/a", "example.com"),
            ("ssh://git@[::1]:2222/a", "::1"),
            ("git@example.com:a/b.git", "example.com"),
            ("example.com:a@b", "example.com"),
            ("git@[::1]:a", "::1"),
            ("[example.com:2222]:a", "example.com"),
        ] {
            assert_eq!(Endpoint::parse(url).unwrap().host, host, "{url}");
        }
        for url in [
            "/srv/a:b",
            "../a",
            r"C:\a",
            "C:/a",
            "file:///srv/a",
            "git://example.com/a",
            "ext::sh -c x",
            "https:///a",
            "",
        ] {
            assert_eq!(Endpoint::parse(url), None, "{url}");
        }
    }

    #[test]
    fn a_password_needs_its_server_and_its_transport() {
        let token = credential(CredentialKind::Password, "https://me@github.com");
        assert!(expected(&["https://github.com/a/b"]).allows(&token, true));
        // A submodule can start ssh, although no SSH server is expected.
        assert!(!expected(&["https://github.com/a/b"]).allows(&token, false));
        for urls in [
            &[][..],
            &["https://gitlab.com/a/b"],
            &["http://github.com/a/b"],
            &["https://github.com:8443/a/b"],
            &["git@github.com:a/b"],
        ] {
            assert!(!expected(urls).allows(&token, true), "{urls:?}");
        }
        // A fetch of all remotes, one of which is hostile.
        let both = expected(&["https://github.com/a/b", "ssh://evil.example/a"]);
        assert!(both.allows(&token, true));
        assert!(!both.allows(&token, false));

        let password = credential(CredentialKind::Password, "ssh://me@example.com");
        assert!(expected(&["example.com:a"]).allows(&password, false));
        assert!(!expected(&["example.com:a"]).allows(&password, true));
        assert!(!expected(&["evil.example:a"]).allows(&password, false));
        assert!(!expected(&["https://example.com/a"]).allows(&password, false));
    }

    #[test]
    fn a_passphrase_needs_ssh_or_a_signature() {
        let passphrase = credential(CredentialKind::Passphrase, "/home/me/.ssh/id");
        assert!(expected(&["example.com:a"]).allows(&passphrase, false));
        assert!(!expected(&["example.com:a"]).allows(&passphrase, true));
        assert!(!expected(&["https://example.com/a"]).allows(&passphrase, false));
        assert!(!Expected::default().allows(&passphrase, false));
        let signing = Expected {
            keys: vec!["/home/me/.ssh/id".to_owned()],
            ..Expected::default()
        };
        assert!(signing.allows(&passphrase, false));
        let other = credential(CredentialKind::Passphrase, "/home/me/.ssh/other");
        assert!(!signing.allows(&other, false));
    }

    #[test]
    fn the_token_of_an_account_is_never_an_answer() {
        let token = credential(CredentialKind::AccessToken, "https://me@github.com");
        assert!(!expected(&["https://github.com/a/b"]).allows(&token, true));
    }
}
