//! Accounts. Their tokens only go in: no command returns one.

use forge::{PlatformKind, guess_platform, parse_remote_url};

use crate::{
    commands::State,
    error::AppResult,
    forge::{CheckedForgeAccount, ForgeAccountInfo, HostedRemote, NewAccount},
    ids::RepoId,
    secrets::Secret,
};

#[tauri::command]
pub async fn forge_accounts(state: State<'_>) -> AppResult<Vec<ForgeAccountInfo>> {
    Ok(state.forge_accounts())
}

/// The platform of a server, or `null` if it is not recognised. Public servers are known; the
/// others are asked, without any credential.
#[tauri::command]
pub async fn forge_detect(
    web_url: String,
    allow_insecure_http: bool,
) -> AppResult<Option<PlatformKind>> {
    let host = parse_remote_url(&format!("{}/a/b", web_url.trim_end_matches('/')));
    if let Some(platform) = host.and_then(|remote| guess_platform(&remote.host)) {
        return Ok(Some(platform));
    }
    Ok(forge::detect_platform(&web_url, allow_insecure_http).await?)
}

/// Checks a token with the platform, then keeps it in the keyring.
#[tauri::command]
pub async fn forge_add_account(
    state: State<'_>,
    platform: PlatformKind,
    web_url: String,
    allow_insecure_http: bool,
    token: Secret,
    use_for_git: bool,
) -> AppResult<CheckedForgeAccount> {
    let new = NewAccount {
        platform,
        web_url,
        allow_insecure_http,
        token,
        use_for_git,
    };
    state.add_forge_account(new).await
}

#[tauri::command]
pub async fn forge_replace_token(
    state: State<'_>,
    account_id: String,
    token: Secret,
) -> AppResult<CheckedForgeAccount> {
    state.replace_forge_token(&account_id, token).await
}

/// Asks the platform whether the token still works.
#[tauri::command]
pub async fn forge_check_account(
    state: State<'_>,
    account_id: String,
) -> AppResult<CheckedForgeAccount> {
    let owner = state.forge(&account_id).await?.current_user().await?;
    Ok(CheckedForgeAccount {
        id: account_id,
        login: owner.user.login,
        missing_scopes: owner.missing_scopes,
    })
}

/// Forgets an account and its token. The token still works: only the platform can revoke it.
#[tauri::command]
pub async fn forge_remove_account(state: State<'_>, account_id: String) -> AppResult<()> {
    state.remove_forge_account(&account_id).await
}

/// Lets git sign in with the token over HTTPS, or not any more.
#[tauri::command]
pub async fn forge_use_for_git(
    state: State<'_>,
    account_id: String,
    allowed: bool,
) -> AppResult<()> {
    state.use_forge_for_git(&account_id, allowed).await
}

/// Tells which account serves the remotes of a host, or `null` to let the app find out.
#[tauri::command]
pub async fn forge_link_host(
    state: State<'_>,
    host: String,
    account_id: Option<String>,
) -> AppResult<()> {
    if let Some(id) = &account_id {
        state.forge_account(id)?;
    }
    state.change_forge_settings(|forge| {
        match account_id {
            Some(id) => forge.hosts.insert(host, id),
            None => forge.hosts.remove(&host),
        };
    })
}

/// The remotes of a repository, with the accounts that serve them. No network access.
#[tauri::command]
pub async fn forge_remotes(state: State<'_>, repo_id: RepoId) -> AppResult<Vec<HostedRemote>> {
    let state = &*state;
    state
        .read(&repo_id, "forge_remotes")
        .try_run(|git| async move { state.hosted_remotes(&git).await })
        .await
}
