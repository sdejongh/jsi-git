//! Credentials. Secrets never appear in `Debug` output and are never serialised.

use std::fmt;

/// A token. Its value is only readable inside this crate.
#[derive(Clone, PartialEq, Eq)]
pub struct Secret(String);

impl Secret {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into().trim().to_owned())
    }

    pub(crate) fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(***)")
    }
}

/// How requests are authenticated.
///
/// Non-exhaustive so that an OAuth variant (access token, refresh token, expiry)
/// can be added. A refreshed token is installed with
/// [`Forge::set_credential`](crate::Forge::set_credential).
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub enum Credential {
    /// Personal access token.
    Token(Secret),
}

impl Credential {
    pub fn token(value: impl Into<String>) -> Self {
        Self::Token(Secret::new(value))
    }

    pub(crate) fn secret(&self) -> &Secret {
        match self {
            Self::Token(secret) => secret,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_hides_the_token() {
        let credential = Credential::token("ghp_verysecret");
        assert!(!format!("{credential:?} {credential:#?}").contains("verysecret"));
    }
}
