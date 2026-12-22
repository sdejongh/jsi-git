//! Passwords, tokens and passphrases, kept in the keyring of the system.

use std::{
    collections::HashMap,
    fmt,
    sync::{Arc, Mutex},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;
use zeroize::Zeroizing;

use crate::{
    error::{AppError, AppErrorKind, AppResult},
    store::{Document, Store},
};

/// Name under which the secrets appear in the keyring.
const SERVICE: &str = "io.github.sdejongh.jsi-git";

/// The system may ask the user to unlock the keyring.
const TIMEOUT: Duration = Duration::from_secs(120);

/// A text that never appears in a log, and is erased from memory after use.
#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(from = "String")]
pub struct Secret(Zeroizing<String>);

impl Secret {
    /// Every call is a place to check.
    pub fn reveal(&self) -> &str {
        &self.0
    }
}

impl From<String> for Secret {
    fn from(text: String) -> Self {
        Self(Zeroizing::new(text))
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(***)")
    }
}

/// Somewhere to keep secrets. The functions can block, for as long as the system asks the user.
pub trait SecretStore: Send + Sync {
    fn get(&self, key: &str) -> AppResult<Option<Secret>>;
    fn set(&self, key: &str, secret: &Secret) -> AppResult<()>;
    /// Not an error if there is none.
    fn delete(&self, key: &str) -> AppResult<()>;
    /// Whether secrets can be stored at all.
    fn check(&self) -> AppResult<()>;
}

/// Keeps secrets until the app closes.
#[derive(Default)]
pub struct MemoryStore(Mutex<HashMap<String, Secret>>);

impl SecretStore for MemoryStore {
    fn get(&self, key: &str) -> AppResult<Option<Secret>> {
        Ok(crate::lock(&self.0).get(key).cloned())
    }

    fn set(&self, key: &str, secret: &Secret) -> AppResult<()> {
        crate::lock(&self.0).insert(key.to_owned(), secret.clone());
        Ok(())
    }

    fn delete(&self, key: &str) -> AppResult<()> {
        crate::lock(&self.0).remove(key);
        Ok(())
    }

    fn check(&self) -> AppResult<()> {
        Ok(())
    }
}

/// Secret Service on Linux, Credential Manager on Windows.
#[derive(Default)]
pub struct SystemStore {
    is_connected: Mutex<bool>,
}

impl SystemStore {
    fn entry(&self, key: &str) -> AppResult<keyring_core::Entry> {
        self.check()?;
        keyring_core::Entry::new(SERVICE, key).map_err(unavailable)
    }
}

impl SecretStore for SystemStore {
    fn get(&self, key: &str) -> AppResult<Option<Secret>> {
        match self.entry(key)?.get_password() {
            Ok(secret) => Ok(Some(secret.into())),
            Err(keyring_core::Error::NoEntry) => Ok(None),
            Err(error) => Err(unavailable(error)),
        }
    }

    fn set(&self, key: &str, secret: &Secret) -> AppResult<()> {
        let entry = self.entry(key)?;
        entry.set_password(secret.reveal()).map_err(unavailable)
    }

    fn delete(&self, key: &str) -> AppResult<()> {
        match self.entry(key)?.delete_credential() {
            Ok(()) | Err(keyring_core::Error::NoEntry) => Ok(()),
            Err(error) => Err(unavailable(error)),
        }
    }

    /// Connects if needed. Tries again each time, since the service can be started later.
    fn check(&self) -> AppResult<()> {
        let mut is_connected = crate::lock(&self.is_connected);
        if !*is_connected {
            #[cfg(all(unix, not(target_os = "macos")))]
            let store = zbus_secret_service_keyring_store::Store::new();
            #[cfg(windows)]
            let store = windows_native_keyring_store::Store::new();
            #[cfg(target_os = "macos")]
            let store: keyring_core::Result<Arc<keyring_core::mock::Store>> = Err(
                keyring_core::Error::NotSupportedByStore("not supported on this system".into()),
            );
            keyring_core::set_default_store(store.map_err(unavailable)?);
            *is_connected = true;
        }
        Ok(())
    }
}

/// The messages of `keyring_core` do not contain the secrets, except when it cannot decode one.
#[allow(clippy::needless_pass_by_value)] // For `map_err`.
fn unavailable(error: keyring_core::Error) -> AppError {
    use keyring_core::Error;
    let reason = match &error {
        Error::BadEncoding(_) | Error::BadDataFormat(..) => "the stored value is not text",
        _ => &error.to_string(),
    };
    let hint = if cfg!(target_os = "linux") {
        ". Check that a keyring such as GNOME Keyring, KWallet or KeePassXC is running and unlocked"
    } else {
        ""
    };
    AppError::new(
        AppErrorKind::KeyringUnavailable,
        format!("the keyring of the system cannot be used: {reason}{hint}"),
    )
}

/// What a stored secret is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum CredentialKind {
    Username,
    Password,
    Passphrase,
    /// Of an account on a hosting platform.
    AccessToken,
}

/// Something in the keyring, without the secret itself.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StoredCredential {
    pub kind: CredentialKind,
    /// URL of a server, with the user name for a password or a token; or path of an SSH key.
    pub target: String,
}

impl StoredCredential {
    pub fn key(&self) -> String {
        let kind = match self.kind {
            CredentialKind::Username => "username",
            CredentialKind::Password => "password",
            CredentialKind::Passphrase => "passphrase",
            CredentialKind::AccessToken => "token",
        };
        format!("{kind}:{}", self.target)
    }
}

/// A keyring cannot be listed: this is what the app stored in it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct CredentialIndex {
    credentials: Vec<StoredCredential>,
}

impl Document for CredentialIndex {
    const VERSION: u64 = 1;

    fn from_json(value: Value) -> (Self, Vec<String>) {
        let list = value.get("credentials").cloned().unwrap_or_default();
        match serde_json::from_value(list) {
            Ok(credentials) => (Self { credentials }, Vec::new()),
            Err(error) => (Self::default(), vec![error.to_string()]),
        }
    }
}

/// How long to keep an answer of the user.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum Remember {
    #[default]
    No,
    /// Until the app closes.
    Session,
    /// In the keyring of the system.
    Keyring,
}

/// The secrets the app knows, wherever they are.
pub struct Vault {
    system: Arc<dyn SecretStore>,
    session: Arc<MemoryStore>,
    store: Store<CredentialIndex>,
    index: Mutex<CredentialIndex>,
}

impl Vault {
    pub fn load(
        system: Arc<dyn SecretStore>,
        store: Store<CredentialIndex>,
    ) -> (Self, Option<AppError>) {
        let (index, problem) = store.load();
        let vault = Self {
            system,
            session: Arc::default(),
            store,
            index: Mutex::new(index),
        };
        (vault, problem)
    }

    pub async fn check(&self) -> AppResult<()> {
        blocking(&self.system, |store| store.check()).await
    }

    pub fn list(&self) -> Vec<StoredCredential> {
        crate::lock(&self.index).credentials.clone()
    }

    /// Does not bother the keyring for something the app did not put there.
    pub async fn get(&self, credential: &StoredCredential) -> AppResult<Option<Secret>> {
        let key = credential.key();
        if let Some(secret) = self.session.get(&key)? {
            return Ok(Some(secret));
        }
        if !self.list().contains(credential) {
            return Ok(None);
        }
        blocking(&self.system, move |store| store.get(&key)).await
    }

    pub async fn remember(
        &self,
        credential: &StoredCredential,
        secret: Secret,
        remember: Remember,
    ) -> AppResult<()> {
        let key = credential.key();
        match remember {
            Remember::No => Ok(()),
            Remember::Session => self.session.set(&key, &secret),
            Remember::Keyring => {
                blocking(&self.system, move |store| store.set(&key, &secret)).await?;
                self.change_index(|credentials| {
                    if !credentials.contains(credential) {
                        credentials.push(credential.clone());
                    }
                })
            }
        }
    }

    pub async fn forget(&self, credential: &StoredCredential) -> AppResult<()> {
        let key = credential.key();
        self.session.delete(&key)?;
        if self.list().contains(credential) {
            blocking(&self.system, move |store| store.delete(&key)).await?;
            self.change_index(|credentials| credentials.retain(|other| other != credential))?;
        }
        Ok(())
    }

    fn change_index(&self, change: impl FnOnce(&mut Vec<StoredCredential>)) -> AppResult<()> {
        let mut index = crate::lock(&self.index);
        change(&mut index.credentials);
        self.store.save(&index)
    }
}

async fn blocking<T: Send + 'static>(
    store: &Arc<dyn SecretStore>,
    call: impl FnOnce(&dyn SecretStore) -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    let store = store.clone();
    let task = tokio::task::spawn_blocking(move || call(&*store));
    let failed = |reason: &str| AppError::new(AppErrorKind::KeyringUnavailable, reason);
    match tokio::time::timeout(TIMEOUT, task).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err(failed("the keyring of the system failed")),
        Err(_) => Err(failed("the keyring of the system does not answer")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A system without any keyring.
    struct NoStore;

    impl SecretStore for NoStore {
        fn get(&self, _: &str) -> AppResult<Option<Secret>> {
            self.check().map(|()| None)
        }
        fn set(&self, _: &str, _: &Secret) -> AppResult<()> {
            self.check()
        }
        fn delete(&self, _: &str) -> AppResult<()> {
            self.check()
        }
        fn check(&self) -> AppResult<()> {
            Err(unavailable(keyring_core::Error::NoDefaultStore))
        }
    }

    fn credential() -> StoredCredential {
        StoredCredential {
            kind: CredentialKind::Password,
            target: "https://me@example.com".to_owned(),
        }
    }

    fn secret(text: &str) -> Secret {
        text.to_owned().into()
    }

    #[test]
    fn secrets_are_not_printed() {
        assert_eq!(
            format!("{:?}", Some(secret("hunter2"))),
            "Some(Secret(***))"
        );
        let error = unavailable(keyring_core::Error::BadEncoding(b"hunter2".to_vec()));
        assert!(!error.message.contains("104, 117"), "{error}");
    }

    #[tokio::test]
    async fn remembering_and_forgetting() {
        let directory = tempfile::tempdir().unwrap();
        let system: Arc<MemoryStore> = Arc::default();
        let load = || {
            let store = Store::new(directory.path(), "credentials.json");
            Vault::load(system.clone(), store).0
        };
        let vault = load();
        let credential = credential();
        vault
            .remember(&credential, secret("a"), Remember::No)
            .await
            .unwrap();
        assert_eq!(vault.get(&credential).await.unwrap(), None);
        vault
            .remember(&credential, secret("a"), Remember::Session)
            .await
            .unwrap();
        assert_eq!(vault.get(&credential).await.unwrap(), Some(secret("a")));
        assert_eq!(load().get(&credential).await.unwrap(), None);
        vault.forget(&credential).await.unwrap();

        vault
            .remember(&credential, secret("hunter2"), Remember::Keyring)
            .await
            .unwrap();
        assert_eq!(load().list(), std::slice::from_ref(&credential));
        assert_eq!(
            load().get(&credential).await.unwrap(),
            Some(secret("hunter2"))
        );
        let file = std::fs::read_to_string(directory.path().join("credentials.json")).unwrap();
        assert!(!file.contains("hunter2"));
        load().forget(&credential).await.unwrap();
        assert_eq!(system.get(&credential.key()).unwrap(), None);
        assert!(load().list().is_empty());
    }

    #[tokio::test]
    async fn without_a_keyring() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::new(directory.path(), "credentials.json");
        let (vault, _) = Vault::load(Arc::new(NoStore), store);
        let credential = credential();
        assert_eq!(vault.get(&credential).await.unwrap(), None);
        let error = vault
            .remember(&credential, secret("a"), Remember::Keyring)
            .await
            .unwrap_err();
        assert!(error.is(AppErrorKind::KeyringUnavailable));
        assert!(vault.list().is_empty());
        // The session is always possible.
        vault
            .remember(&credential, secret("a"), Remember::Session)
            .await
            .unwrap();
        assert!(vault.get(&credential).await.unwrap().is_some());
    }
}
