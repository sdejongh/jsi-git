//! Accounts on hosting platforms, and which one serves a remote.
//!
//! A token is only kept in the keyring, under the address and the name of its account: an address
//! changed in the settings finds no token, instead of receiving one that belongs elsewhere.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use forge::{
    Capabilities, Credential, Forge, ForgeConfig, ForgeError, PlatformKind, RemoteRepository,
    RepoRef, guess_platform, parse_remote_url,
};
use git_core::{Git, refs, runner::strip_appimage, sync::effective_url, validate::RemoteName};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{AppError, AppErrorKind, AppResult},
    events::AppEvent,
    ids::random_hex,
    secrets::{CredentialKind, Remember, Secret, StoredCredential},
    settings::{ForgeAccount, ForgeSettings},
    state::AppState,
};

/// `ssh -G` only reads files, but these can run commands (`Match exec`).
const SSH_TIMEOUT: Duration = Duration::from_secs(5);

/// How long to trust what `ssh -G` said: its configuration rarely changes.
const ALIAS_LIFETIME: Duration = Duration::from_secs(300);

/// An account, and what the UI can do with it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ForgeAccountInfo {
    #[serde(flatten)]
    pub account: ForgeAccount,
    /// Whether its token is in the keyring. If not, ask for a new one.
    pub has_token: bool,
    pub capabilities: Capabilities,
}

/// A remote of a repository, seen as a repository of a hosting platform.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct HostedRemote {
    /// Name of the remote.
    pub remote: String,
    /// `null` if the address is a folder.
    pub host: Option<String>,
    /// The repository on this host, if an account serves it.
    pub repo: Option<RepoRef>,
    /// The accounts that serve this host, the owner of the repository first.
    pub accounts: Vec<String>,
    /// What the name of the host suggests, to add an account.
    pub platform: Option<PlatformKind>,
    pub web_url: Option<String>,
}

/// What the app remembers about the accounts while it runs.
#[derive(Default)]
pub struct Forges {
    clients: Mutex<HashMap<String, Client>>,
    aliases: Mutex<HashMap<String, (Instant, Option<String>)>>,
}

struct Client {
    account: ForgeAccount,
    forge: Arc<dyn Forge>,
}

/// Where the token of an account is kept.
fn token_of(account: &ForgeAccount) -> StoredCredential {
    StoredCredential {
        kind: CredentialKind::AccessToken,
        target: with_login(&account.web_url, &account.login),
    }
}

/// What git asks to sign in over HTTPS, and where the prompts look for the answer.
fn git_credentials(account: &ForgeAccount) -> [StoredCredential; 2] {
    // Git only names the server.
    let start = account.web_url.find("://").map_or(0, |at| at + 3);
    let end = account.web_url[start..].find('/');
    let origin = end.map_or(&*account.web_url, |end| &account.web_url[..start + end]);
    [
        StoredCredential {
            kind: CredentialKind::Username,
            target: origin.to_owned(),
        },
        StoredCredential {
            kind: CredentialKind::Password,
            target: with_login(origin, &account.login),
        },
    ]
}

fn with_login(url: &str, login: &str) -> String {
    url.replacen("://", &format!("://{login}@"), 1)
}

/// One spelling for each address, so that an account is only added once.
fn tidy(web_url: &str) -> String {
    let web_url = web_url.trim().trim_end_matches('/');
    match web_url.split_once("://") {
        Some((scheme, rest)) => {
            let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
            let slash = if path.is_empty() { "" } else { "/" };
            format!(
                "{}://{}{slash}{path}",
                scheme.to_ascii_lowercase(),
                host.to_ascii_lowercase()
            )
        }
        None => web_url.to_owned(),
    }
}

fn capabilities(platform: PlatformKind) -> Option<Capabilities> {
    // These do not depend on the server.
    let config = ForgeConfig::new(platform, "https://localhost");
    let forge = forge::connect(&config, Credential::token("")).ok()?;
    Some(forge.capabilities())
}

/// The server and the token of an account to add.
pub struct NewAccount {
    pub platform: PlatformKind,
    pub web_url: String,
    pub allow_insecure_http: bool,
    pub token: Secret,
    pub use_for_git: bool,
}

/// An account that the platform recognised.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CheckedForgeAccount {
    pub id: String,
    pub login: String,
    /// Permissions the app needs and the token lacks. Empty if the platform does not tell.
    pub missing_scopes: Vec<String>,
}

impl AppState {
    pub fn forge_account(&self, id: &str) -> AppResult<ForgeAccount> {
        let accounts = self.settings.get().forge.accounts;
        let found = accounts.into_iter().find(|account| account.id == id);
        found.ok_or_else(|| AppError::new(AppErrorKind::ForgeNoToken, "this account was removed"))
    }

    pub fn forge_accounts(&self) -> Vec<ForgeAccountInfo> {
        let stored = self.vault.list();
        let accounts = self.settings.get().forge.accounts.into_iter();
        accounts
            .filter_map(|mut account| {
                let [_, password] = git_credentials(&account);
                account.use_for_git &= stored.contains(&password);
                Some(ForgeAccountInfo {
                    has_token: stored.contains(&token_of(&account)),
                    capabilities: capabilities(account.platform)?,
                    account,
                })
            })
            .collect()
    }

    /// The client of an account. Reads the keyring once, then keeps the client.
    pub async fn forge(&self, account_id: &str) -> AppResult<Arc<dyn Forge>> {
        let account = self.forge_account(account_id)?;
        let credential = token_of(&account);
        // The token can also be forgotten from the list of what the keyring holds.
        let is_kept = self.vault.list().contains(&credential);
        if let Some(client) = crate::lock(&self.forges.clients).get(account_id)
            && is_kept
            && client.account == account
        {
            return Ok(client.forge.clone());
        }
        let token = self.vault.get(&credential).await?.ok_or_else(|| {
            AppError::new(
                AppErrorKind::ForgeNoToken,
                "the token of this account is not in the keyring",
            )
        })?;
        let forge = connect(&account.config(), &token)?;
        let client = Client {
            account,
            forge: forge.clone(),
        };
        crate::lock(&self.forges.clients).insert(account_id.to_owned(), client);
        Ok(forge)
    }

    /// Asks the platform who owns the token, then keeps both. The same account can be added again,
    /// which replaces its token.
    pub async fn add_forge_account(&self, new: NewAccount) -> AppResult<CheckedForgeAccount> {
        // Not to ask for a token in vain.
        self.vault.check().await?;
        let mut account = ForgeAccount {
            id: random_hex(8),
            platform: new.platform,
            web_url: tidy(&new.web_url),
            login: String::new(),
            name: None,
            allow_insecure_http: new.allow_insecure_http,
            use_for_git: false,
        };
        let forge = connect(&account.config(), &new.token)?;
        let owner = forge.current_user().await?;
        account.login = owner.user.login;
        account.name = owner.user.name;
        let accounts = self.settings.get().forge.accounts;
        let known = accounts
            .into_iter()
            .find(|known| known.web_url == account.web_url && known.login == account.login);
        if let Some(known) = known {
            account.id = known.id;
            account.use_for_git = known.use_for_git;
        }
        self.keep_token(&account, new.token).await?;
        let saved = account.clone();
        self.change_forge_settings(|forge| {
            match forge.accounts.iter_mut().find(|a| a.id == saved.id) {
                Some(known) => *known = saved,
                None => forge.accounts.push(saved),
            }
        })?;
        if new.use_for_git {
            self.use_forge_for_git(&account.id, true).await?;
        }
        Ok(CheckedForgeAccount {
            id: account.id,
            login: account.login,
            missing_scopes: owner.missing_scopes,
        })
    }

    pub async fn replace_forge_token(
        &self,
        account_id: &str,
        token: Secret,
    ) -> AppResult<CheckedForgeAccount> {
        let account = self.forge_account(account_id)?;
        let owner = connect(&account.config(), &token)?.current_user().await?;
        if owner.user.login != account.login {
            return Err(AppError::new(
                AppErrorKind::ForgeOtherUser,
                format!("this token belongs to '{}'", owner.user.login),
            ));
        }
        self.keep_token(&account, token).await?;
        Ok(CheckedForgeAccount {
            id: account.id,
            login: account.login,
            missing_scopes: owner.missing_scopes,
        })
    }

    /// Changes the accounts, and announces the new settings.
    pub fn change_forge_settings(&self, change: impl FnOnce(&mut ForgeSettings)) -> AppResult<()> {
        self.settings.change_forge(change)?;
        self.sink
            .emit(AppEvent::SettingsChanged(self.settings.get()));
        Ok(())
    }

    async fn keep_token(&self, account: &ForgeAccount, token: Secret) -> AppResult<()> {
        if account.use_for_git {
            self.give_to_git(account, token.clone()).await?;
        }
        let keyring = Remember::Keyring;
        self.vault
            .remember(&token_of(account), token, keyring)
            .await?;
        crate::lock(&self.forges.clients).remove(&account.id);
        Ok(())
    }

    async fn give_to_git(&self, account: &ForgeAccount, token: Secret) -> AppResult<()> {
        let [username, password] = git_credentials(account);
        let login = account.login.clone().into();
        let keyring = Remember::Keyring;
        self.vault.remember(&username, login, keyring).await?;
        self.vault.remember(&password, token, keyring).await
    }

    /// Lets git sign in with the token of an account, or not any more. One account per server: git
    /// does not tell for which repository it asks.
    pub async fn use_forge_for_git(&self, account_id: &str, allowed: bool) -> AppResult<()> {
        let account = self.forge_account(account_id)?;
        if allowed {
            let token = self.vault.get(&token_of(&account)).await?;
            let token = token.ok_or_else(|| {
                AppError::new(
                    AppErrorKind::ForgeNoToken,
                    "the token of this account is not in the keyring",
                )
            })?;
            self.give_to_git(&account, token).await?;
        } else if account.use_for_git {
            self.take_from_git(&account).await?;
        }
        let [username, _] = git_credentials(&account);
        self.change_forge_settings(|forge| {
            for other in &mut forge.accounts {
                if other.id == account.id {
                    other.use_for_git = allowed;
                } else if allowed && git_credentials(other)[0] == username {
                    other.use_for_git = false;
                }
            }
        })
    }

    async fn take_from_git(&self, account: &ForgeAccount) -> AppResult<()> {
        for credential in git_credentials(account) {
            self.vault.forget(&credential).await?;
        }
        Ok(())
    }

    /// Forgets an account and its token. The token still works: only the platform can revoke it.
    pub async fn remove_forge_account(&self, account_id: &str) -> AppResult<()> {
        let account = self.forge_account(account_id)?;
        if account.use_for_git {
            self.take_from_git(&account).await?;
        }
        self.vault.forget(&token_of(&account)).await?;
        crate::lock(&self.forges.clients).remove(account_id);
        self.change_forge_settings(|forge| {
            forge.accounts.retain(|other| other.id != account_id);
            forge.hosts.retain(|_, id| id != account_id);
        })
    }

    /// The remotes of a repository, with the accounts that serve them. No network access.
    pub async fn hosted_remotes(&self, git: &Git) -> AppResult<Vec<HostedRemote>> {
        let mut hosted = Vec::new();
        for remote in refs::remotes(git).await? {
            let url = match RemoteName::new(&remote.name) {
                Ok(name) => effective_url(git, &name).await?,
                Err(_) => continue,
            };
            hosted.push(self.hosted(remote.name, &url).await);
        }
        Ok(hosted)
    }

    async fn hosted(&self, remote: String, url: &str) -> HostedRemote {
        let Some(mut target) = parse_remote_url(url) else {
            return HostedRemote {
                remote,
                host: None,
                repo: None,
                accounts: Vec::new(),
                platform: None,
                web_url: None,
            };
        };
        let host = target.host.clone();
        let mut served = self.served_by(&target, &host);
        if served.is_empty()
            && target.transport == forge::Transport::Ssh
            && let Some(real) = self.ssh_host(&host).await
            && let Some(real) =
                parse_remote_url(&format!("ssh://{real}/{}/{}", target.owner, target.name))
        {
            target = real;
            served = self.served_by(&target, &host);
        }
        let repo = served.first().map(|(_, repo)| repo.clone());
        HostedRemote {
            remote,
            repo,
            accounts: served.into_iter().map(|(id, _)| id).collect(),
            platform: guess_platform(&target.host),
            web_url: Some(target.web_url()),
            host: Some(host),
        }
    }

    fn served_by(&self, target: &RemoteRepository, host: &str) -> Vec<(String, RepoRef)> {
        let settings = self.settings.get().forge;
        let chosen = settings.hosts.get(host);
        let mut served: Vec<_> = settings
            .accounts
            .iter()
            .filter_map(|account| {
                let is_chosen = chosen == Some(&account.id);
                let repo = target
                    .relative_to(&account.web_url)
                    .or_else(|| is_chosen.then(|| target.repo_ref()))?;
                let is_owner = repo.owner.eq_ignore_ascii_case(&account.login);
                Some((!is_chosen, !is_owner, account.id.clone(), repo))
            })
            .collect();
        served.sort_by_key(|(other, not_owner, ..)| (*other, *not_owner));
        served
            .into_iter()
            .map(|(_, _, id, repo)| (id, repo))
            .collect()
    }

    /// The server behind an alias of the SSH configuration.
    pub(crate) async fn ssh_host(&self, alias: &str) -> Option<String> {
        if let Some((time, host)) = crate::lock(&self.forges.aliases).get(alias)
            && time.elapsed() < ALIAS_LIFETIME
        {
            return host.clone();
        }
        let host = ask_ssh(alias, &self.git_env).await;
        let host = host.filter(|host| !host.eq_ignore_ascii_case(alias));
        let entry = (Instant::now(), host.clone());
        crate::lock(&self.forges.aliases).insert(alias.to_owned(), entry);
        host
    }
}

fn connect(config: &ForgeConfig, token: &Secret) -> Result<Arc<dyn Forge>, ForgeError> {
    forge::connect(config, Credential::token(token.reveal())).map(Arc::from)
}

/// `ssh -G` prints the configuration for a host, without connecting to it.
async fn ask_ssh(
    alias: &str,
    variables: &[(std::ffi::OsString, std::ffi::OsString)],
) -> Option<String> {
    let is_plain = |c: char| c.is_ascii_alphanumeric() || "._-".contains(c);
    if alias.starts_with('-') || !alias.chars().all(is_plain) {
        return None;
    }
    #[allow(clippy::disallowed_methods)] // Not git.
    let mut command = tokio::process::Command::new("ssh");
    strip_appimage(&mut command);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    command
        .args(["-G", "--", alias])
        .envs(variables.iter().map(|(key, value)| (key, value)))
        .current_dir(std::env::temp_dir())
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    let output = tokio::time::timeout(SSH_TIMEOUT, command.output())
        .await
        .ok()?
        .ok()?;
    let text = String::from_utf8(output.stdout).ok()?;
    let host = text
        .lines()
        .find_map(|line| line.strip_prefix("hostname "))?;
    let host = host.trim();
    (!host.is_empty() && host.chars().all(is_plain)).then(|| host.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account(web_url: &str) -> ForgeAccount {
        ForgeAccount {
            id: "1".into(),
            platform: PlatformKind::Gitea,
            web_url: tidy(web_url),
            login: "me".into(),
            name: None,
            allow_insecure_http: false,
            use_for_git: false,
        }
    }

    #[test]
    fn a_token_is_bound_to_its_address() {
        let account = account(" HTTPS://Git.Example.org:8443/Tea/ ");
        assert_eq!(account.web_url, "https://git.example.org:8443/Tea");
        assert_eq!(
            token_of(&account).key(),
            "token:https://me@git.example.org:8443/Tea"
        );
        let [username, password] = git_credentials(&account);
        assert_eq!(username.key(), "username:https://git.example.org:8443");
        assert_eq!(password.key(), "password:https://me@git.example.org:8443");
    }

    #[test]
    fn every_platform_tells_what_it_can_do() {
        for platform in [
            PlatformKind::GitHub,
            PlatformKind::GitLab,
            PlatformKind::Gitea,
            PlatformKind::Forgejo,
        ] {
            assert!(!capabilities(platform).unwrap().merge_methods.is_empty());
        }
    }

    #[tokio::test]
    async fn hosts_never_become_options() {
        for host in ["-oProxyCommand=x", "a b", "a;b", "a\nb"] {
            assert_eq!(ask_ssh(host, &[]).await, None);
        }
    }
}
