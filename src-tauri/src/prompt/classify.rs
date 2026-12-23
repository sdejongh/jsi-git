//! Understanding the questions of git and ssh, which only are a line of text.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::secrets::{CredentialKind, StoredCredential};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum PromptKind {
    Username,
    /// Of an account. For GitHub and others, an access token.
    Password,
    /// Of an SSH key.
    Passphrase,
    /// PIN of a security key, verification code... Never stored.
    OneTimeCode,
    /// The server is unknown. Answer with `confirm`.
    HostKey,
    /// Another yes or no question. Answer with `confirm`.
    Confirm,
    /// Nothing to answer, such as a request to touch the security key. It closes by itself.
    Notice,
    /// Not recognised. Treated as a secret.
    Other,
}

/// A question, and what could be extracted from it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Question {
    pub kind: PromptKind,
    /// The server, such as `github.com`.
    pub host: Option<String>,
    pub username: Option<String>,
    /// Path of an SSH key.
    pub key_path: Option<String>,
    /// Of the key of an unknown server.
    pub fingerprint: Option<String>,
    /// Under what to store the answer.
    pub credential: Option<StoredCredential>,
}

impl Question {
    fn new(kind: PromptKind) -> Self {
        Self {
            kind,
            host: None,
            username: None,
            key_path: None,
            fingerprint: None,
            credential: None,
        }
    }
}

/// `hint` is `SSH_ASKPASS_PROMPT`, with which ssh tells what kind of answer it expects.
pub fn classify(prompt: &str, hint: Option<&str>) -> Question {
    let prompt = prompt.trim();
    if hint == Some("none") {
        return Question::new(PromptKind::Notice);
    }

    // `(me@example.com) Password: `: ssh writes the account, and the server all the rest. This comes
    // first, so that nothing the server says is taken for a question of git or of ssh.
    if let Some((account, question)) = prompt
        .strip_prefix('(')
        .and_then(|rest| rest.split_once(')'))
        && is_account(account)
    {
        let is_password = question.to_lowercase().ends_with("password:");
        return with_account(
            if is_password {
                PromptKind::Password
            } else {
                PromptKind::OneTimeCode
            },
            account,
        );
    }

    // Git: `Username for 'https://example.com': `, and nothing else around.
    if let Some(url) = exactly(prompt, "Username for '", "':") {
        return with_url(PromptKind::Username, CredentialKind::Username, url);
    }
    if let Some(url) = exactly(prompt, "Password for '", "':") {
        return with_url(PromptKind::Password, CredentialKind::Password, url);
    }

    // ssh
    if prompt.contains("authenticity of host") || prompt.contains("(yes/no") {
        let host = between(prompt, "authenticity of host '", "'");
        return Question {
            // `example.com (192.0.2.1)`
            host: host
                .and_then(|host| host.split(' ').next())
                .map(str::to_owned),
            fingerprint: prompt
                .split_whitespace()
                .find(|word| word.starts_with("SHA256:") || word.starts_with("MD5:"))
                .map(|word| word.trim_end_matches('.').to_owned()),
            ..Question::new(PromptKind::HostKey)
        };
    }
    if prompt.starts_with("Please type 'yes'") {
        return Question::new(PromptKind::HostKey);
    }
    if hint == Some("confirm") {
        return Question::new(PromptKind::Confirm);
    }
    let lower = prompt.to_lowercase();
    if lower.contains("passphrase") {
        // `Enter passphrase for key '/home/me/.ssh/id_ed25519': ` from ssh. From ssh-keygen, with
        // double quotes or none, and without `key`.
        let path = exactly(prompt, "Enter passphrase for key '", "':")
            .or_else(|| exactly(prompt, "Enter passphrase for \"", "\":"))
            .or_else(|| exactly(prompt, "Enter passphrase for ", ":"));
        return Question {
            key_path: path.map(str::to_owned),
            credential: path.map(|path| StoredCredential {
                kind: CredentialKind::Passphrase,
                target: path.to_owned(),
            }),
            ..Question::new(PromptKind::Passphrase)
        };
    }
    if lower.contains("pin for") {
        return Question {
            key_path: prompt
                .split_once("key ")
                .map(|(_, path)| path.trim_end_matches([' ', ':']).to_owned()),
            ..Question::new(PromptKind::OneTimeCode)
        };
    }
    // `me@example.com's password: `
    if let Some(account) = prompt.strip_suffix("'s password:")
        && is_account(account)
    {
        return with_account(PromptKind::Password, account);
    }
    Question::new(PromptKind::Other)
}

/// What is between `start` and `end`, if the text is nothing else.
fn exactly<'a>(text: &'a str, start: &str, end: &str) -> Option<&'a str> {
    let inside = text.strip_prefix(start)?.strip_suffix(end)?;
    (!inside.is_empty() && !inside.contains(char::is_control)).then_some(inside)
}

/// `me@example.com`
fn is_account(text: &str) -> bool {
    text.contains('@') && !text.contains(|c: char| c.is_whitespace() || c.is_control())
}

fn between<'a>(text: &'a str, start: &str, end: &str) -> Option<&'a str> {
    let (_, rest) = text.split_once(start)?;
    Some(rest.split_once(end)?.0)
}

fn with_url(kind: PromptKind, stored: CredentialKind, url: &str) -> Question {
    let (scheme, rest) = url.split_once("://").unwrap_or(("", url));
    // Others, such as `ssh`, would name a secret that is not for git.
    let is_http = ["http", "https"]
        .iter()
        .any(|known| scheme.eq_ignore_ascii_case(known));
    let authority = rest.split('/').next().unwrap_or(rest);
    let (username, host) = match authority.rsplit_once('@') {
        Some((username, host)) => (Some(username.to_owned()), host),
        None => (None, authority),
    };
    Question {
        host: Some(host.to_owned()),
        username,
        credential: is_http.then(|| StoredCredential {
            kind: stored,
            target: url.to_owned(),
        }),
        ..Question::new(kind)
    }
}

fn with_account(kind: PromptKind, account: &str) -> Question {
    let (username, host) = match account.rsplit_once('@') {
        Some((username, host)) => (Some(username.to_owned()), host),
        None => (None, account),
    };
    Question {
        host: Some(host.to_owned()),
        username,
        credential: (kind == PromptKind::Password).then(|| StoredCredential {
            kind: CredentialKind::Password,
            target: format!("ssh://{account}"),
        }),
        ..Question::new(kind)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(question: &Question) -> Option<String> {
        question.credential.as_ref().map(StoredCredential::key)
    }

    #[test]
    fn git_over_https() {
        let question = classify("Username for 'https://example.com:8443': ", None);
        assert_eq!(question.kind, PromptKind::Username);
        assert_eq!(question.host.as_deref(), Some("example.com:8443"));
        assert_eq!(
            key(&question).as_deref(),
            Some("username:https://example.com:8443")
        );
        let question = classify("Password for 'https://me%40work.com@example.com': ", None);
        assert_eq!(question.kind, PromptKind::Password);
        assert_eq!(question.host.as_deref(), Some("example.com"));
        assert_eq!(question.username.as_deref(), Some("me%40work.com"));
        assert_eq!(
            key(&question).as_deref(),
            Some("password:https://me%40work.com@example.com")
        );
    }

    #[test]
    fn ssh_passphrases_and_passwords() {
        for prompt in [
            "Enter passphrase for key '/home/me/.ssh/id ed25519': ",
            "Enter passphrase for /home/me/.ssh/id ed25519: ",
            "Enter passphrase for \"/home/me/.ssh/id ed25519\": ",
        ] {
            let question = classify(prompt, None);
            assert_eq!(question.kind, PromptKind::Passphrase);
            assert_eq!(
                question.key_path.as_deref(),
                Some("/home/me/.ssh/id ed25519")
            );
            assert_eq!(
                key(&question).as_deref(),
                Some("passphrase:/home/me/.ssh/id ed25519")
            );
        }
        for prompt in ["me@example.com's password: ", "(me@example.com) Password: "] {
            let question = classify(prompt, None);
            assert_eq!(question.kind, PromptKind::Password);
            assert_eq!(question.username.as_deref(), Some("me"));
            assert_eq!(
                key(&question).as_deref(),
                Some("password:ssh://me@example.com")
            );
        }
    }

    #[test]
    fn the_text_of_a_server_is_not_a_question_of_git() {
        for prompt in [
            "Welcome! Password for 'https://me@github.com': ",
            "(git@evil.example) Password for 'https://me@github.com': ",
            "Password for 'https://me@github.com': please",
            "(git@evil.example) Enter passphrase for key '/home/me/.ssh/id': ",
            "Please enter passphrase for key '/home/me/.ssh/id': ",
            "Hello me@example.com's password: ",
            "Password for 'ssh://me@example.com': ",
        ] {
            assert_eq!(classify(prompt, None).credential, None, "{prompt}");
        }
    }

    #[test]
    fn unknown_server() {
        let question = classify(
            "The authenticity of host 'example.com (192.0.2.1)' can't be established.\n\
             ED25519 key fingerprint is SHA256:abc+/def.\n\
             This key is not known by any other names.\n\
             Are you sure you want to continue connecting (yes/no/[fingerprint])? ",
            None,
        );
        assert_eq!(question.kind, PromptKind::HostKey);
        assert_eq!(question.host.as_deref(), Some("example.com"));
        assert_eq!(question.fingerprint.as_deref(), Some("SHA256:abc+/def"));
        assert_eq!(question.credential, None);
        let again = classify("Please type 'yes', 'no' or the fingerprint: ", None);
        assert_eq!(again.kind, PromptKind::HostKey);
    }

    #[test]
    fn what_must_not_be_stored() {
        for (prompt, hint, kind) in [
            (
                "(me@example.com) Verification code: ",
                None,
                PromptKind::OneTimeCode,
            ),
            (
                "Enter PIN for ED25519-SK key /home/me/.ssh/id: ",
                None,
                PromptKind::OneTimeCode,
            ),
            (
                "Confirm user presence for key ED25519-SK SHA256:abc",
                Some("none"),
                PromptKind::Notice,
            ),
            (
                "Allow use of key /home/me/.ssh/id?",
                Some("confirm"),
                PromptKind::Confirm,
            ),
            ("Anything else: ", None, PromptKind::Other),
            ("", None, PromptKind::Other),
        ] {
            let question = classify(prompt, hint);
            assert_eq!(question.kind, kind, "{prompt}");
            assert_eq!(question.credential, None, "{prompt}");
        }
    }
}
