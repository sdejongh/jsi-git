//! Choosing paths, and replacing text in contents.

use std::fmt;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{error::GitError, path::RepoPath};

/// Files or directories to find in every commit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum PathPattern {
    /// Exactly this file, or this directory with all it contains.
    Path { path: RepoPath },
    /// Written as in `.gitignore`.
    Glob { glob: PathGlob },
}

/// A pattern with the syntax of `.gitignore`: without `/` it matches a name at any depth, and with
/// one it starts from the root. `*` and `?` do not match `/`, `**` does. A final `/` only matches
/// directories. There is no negation and no comment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(try_from = "String", into = "String")]
#[ts(export, type = "string")]
pub struct PathGlob {
    text: String,
    pattern: Vec<u8>,
    is_anchored: bool,
    only_directories: bool,
}

impl PathGlob {
    pub fn new(text: impl Into<String>) -> crate::Result<Self> {
        let text = text.into();
        let only_directories = text.ends_with('/');
        let body = text.strip_suffix('/').unwrap_or(&text);
        let is_anchored = body.contains('/');
        let pattern = body.strip_prefix('/').unwrap_or(body).as_bytes().to_vec();
        if pattern.is_empty() || pattern.contains(&0) {
            return Err(GitError::invalid(format!(
                "invalid pattern '{}'",
                text.escape_debug()
            )));
        }
        Ok(Self {
            pattern,
            is_anchored,
            only_directories,
            text,
        })
    }

    fn matches(&self, path: &[u8], is_directory: bool) -> bool {
        if self.only_directories && !is_directory {
            return false;
        }
        let subject = if self.is_anchored {
            path
        } else {
            path.rsplit(|byte| *byte == b'/').next().unwrap_or(path)
        };
        wildmatch(&self.pattern, subject)
    }
}

impl From<PathGlob> for String {
    fn from(glob: PathGlob) -> Self {
        glob.text
    }
}

impl TryFrom<String> for PathGlob {
    type Error = GitError;
    fn try_from(text: String) -> crate::Result<Self> {
        Self::new(text)
    }
}

impl PathPattern {
    /// Whether an entry is chosen itself. Inside of a chosen directory, everything is.
    pub(super) fn matches(&self, path: &[u8], is_directory: bool) -> bool {
        match self {
            Self::Path { path: wanted } => {
                let wanted = wanted.as_bytes();
                match wanted.strip_suffix(b"/") {
                    Some(wanted) => is_directory && wanted == path,
                    None => wanted == path,
                }
            }
            Self::Glob { glob } => glob.matches(path, is_directory),
        }
    }

    /// Whether something in this directory, whose path ends with `/`, can be chosen.
    pub(super) fn can_match_under(&self, directory: &[u8]) -> bool {
        match self {
            Self::Path { path } => {
                path.as_bytes().starts_with(directory) && path.as_bytes() != directory
            }
            Self::Glob { .. } => true,
        }
    }
}

/// The matching of `wildmatch.c` with `WM_PATHNAME`.
fn wildmatch(pattern: &[u8], text: &[u8]) -> bool {
    // Where to try again when what follows a star does not match: (pattern, text, crosses `/`).
    // A `**` needs its own, to come back to after the stars that follow it.
    let mut star: Option<(usize, usize)> = None;
    let mut deep_star: Option<(usize, usize)> = None;
    let (mut p, mut t) = (0, 0);
    loop {
        let step = if p < pattern.len() && pattern[p] == b'*' {
            let length = pattern[p..]
                .iter()
                .take_while(|byte| **byte == b'*')
                .count();
            let after = p + length;
            let starts = p == 0 || pattern[p - 1] == b'/';
            let ends = after == pattern.len() || pattern[after] == b'/';
            if length >= 2 && starts && ends {
                if after == pattern.len() {
                    // `dir/**` matches what is inside, not the directory.
                    return t < text.len();
                }
                // `**/` also matches no directory at all.
                p = after + 1;
                deep_star = Some((p, t));
                star = None;
            } else {
                p = after;
                star = Some((p, t));
            }
            continue;
        } else if t == text.len() {
            if p == pattern.len() {
                return true;
            }
            None
        } else {
            match_one(&pattern[p..], text[t])
        };
        if let Some(length) = step {
            p += length;
            t += 1;
            continue;
        }
        // Extend the last star by one character, or by one directory for `**/`.
        if let Some((after, from)) = star
            && from < text.len()
            && text[from] != b'/'
        {
            star = Some((after, from + 1));
            (p, t) = (after, from + 1);
        } else if let Some((after, from)) = deep_star
            && let Some(slash) = text[from..].iter().position(|byte| *byte == b'/')
        {
            let next = from + slash + 1;
            deep_star = Some((after, next));
            star = None;
            (p, t) = (after, next);
        } else {
            return false;
        }
    }
}

/// Matches one character other than a star, and returns the length of what matched it.
fn match_one(pattern: &[u8], byte: u8) -> Option<usize> {
    match *pattern.first()? {
        b'?' => (byte != b'/').then_some(1),
        b'\\' => (*pattern.get(1)? == byte).then_some(2),
        b'[' => {
            let mut index = 1;
            let negated = matches!(pattern.get(index), Some(b'!' | b'^'));
            index += usize::from(negated);
            let first = index;
            let mut found = false;
            loop {
                let mut low = *pattern.get(index)?;
                if low == b']' && index > first {
                    break;
                }
                if low == b'['
                    && pattern.get(index + 1) == Some(&b':')
                    && let Some(length) = pattern[index + 2..].iter().position(|b| *b == b']')
                    && let Some(name) = pattern[index + 2..][..length].strip_suffix(b":")
                {
                    found |= is_in_class(name, byte)?;
                    index += length + 3;
                    continue;
                }
                if low == b'\\' {
                    index += 1;
                    low = *pattern.get(index)?;
                }
                index += 1;
                let mut high = low;
                if pattern.get(index) == Some(&b'-')
                    && pattern.get(index + 1).is_some_and(|end| *end != b']')
                {
                    index += 1;
                    if pattern[index] == b'\\' {
                        index += 1;
                    }
                    high = *pattern.get(index)?;
                    index += 1;
                }
                found |= low == byte || (low..=high).contains(&byte);
            }
            (found != negated && byte != b'/').then_some(index + 1)
        }
        literal => (literal == byte).then_some(1),
    }
}

/// `None` if the class does not exist.
fn is_in_class(name: &[u8], byte: u8) -> Option<bool> {
    Some(match name {
        b"alnum" => byte.is_ascii_alphanumeric(),
        b"alpha" => byte.is_ascii_alphabetic(),
        b"blank" => matches!(byte, b' ' | b'\t'),
        b"cntrl" => byte.is_ascii_control(),
        b"digit" => byte.is_ascii_digit(),
        b"graph" => byte.is_ascii_graphic(),
        b"lower" => byte.is_ascii_lowercase(),
        b"print" => byte.is_ascii_graphic() || byte == b' ',
        b"punct" => byte.is_ascii_punctuation(),
        b"space" => matches!(byte, b' ' | b'\t'..=b'\r'),
        b"upper" => byte.is_ascii_uppercase(),
        b"xdigit" => byte.is_ascii_hexdigit(),
        _ => return None,
    })
}

/// Text that must not be shown nor logged. It can be received but not sent: it does not implement
/// `Serialize`, and is masked when formatted.
#[derive(Clone, PartialEq, Eq, Deserialize, TS)]
#[serde(transparent)]
#[ts(export, type = "string")]
pub struct Secret(String);

impl Secret {
    pub fn new(text: impl Into<String>) -> Self {
        Self(text.into())
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(***)")
    }
}

/// Text to replace everywhere, such as a password that was committed.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TextReplacement {
    /// Exact text, case included. Can span several lines.
    pub find: Secret,
    /// `***REMOVED***` if not given.
    #[serde(default)]
    #[ts(optional)]
    pub replace: Option<Secret>,
}

const DEFAULT_REPLACEMENT: &str = "***REMOVED***";

/// Replaces several texts in one pass, so that a replacement is never replaced itself. Where
/// several match, the longest wins.
pub(super) struct Replacer {
    texts: Vec<(Vec<u8>, Vec<u8>)>,
    starts: [bool; 256],
    /// The texts to find, in both forms of UTF-16.
    wide: Vec<Vec<u8>>,
}

impl Replacer {
    pub fn new(replacements: &[TextReplacement]) -> crate::Result<Self> {
        let mut starts = [false; 256];
        let mut texts = Vec::with_capacity(replacements.len());
        let mut wide = Vec::with_capacity(replacements.len() * 2);
        for TextReplacement { find, replace } in replacements {
            let Some(first) = find.0.bytes().next() else {
                return Err(GitError::invalid("the text to replace is empty"));
            };
            starts[usize::from(first)] = true;
            let replace = replace.as_ref().map_or(DEFAULT_REPLACEMENT, |new| &new.0);
            if replace.contains(&find.0) {
                return Err(GitError::invalid(
                    "the replacement contains the text to replace",
                ));
            }
            texts.push((find.0.clone().into_bytes(), replace.as_bytes().to_vec()));
            wide.push(find.0.encode_utf16().flat_map(u16::to_le_bytes).collect());
            wide.push(find.0.encode_utf16().flat_map(u16::to_be_bytes).collect());
        }
        texts.sort_by_key(|(find, _)| std::cmp::Reverse(find.len()));
        Ok(Self {
            texts,
            starts,
            wide,
        })
    }

    /// Whether a binary file contains some of the texts, also as Windows programs write them.
    pub fn is_in_binary(&self, content: &[u8]) -> bool {
        self.replace(content).is_some()
            || self.wide.iter().any(|text| {
                content
                    .windows(text.len())
                    .any(|part| part[0] == text[0] && part == text)
            })
    }

    pub fn is_empty(&self) -> bool {
        self.texts.is_empty()
    }

    /// `None` if there is nothing to replace.
    pub fn replace(&self, content: &[u8]) -> Option<Vec<u8>> {
        let mut out: Option<Vec<u8>> = None;
        let mut copied = 0;
        let mut index = 0;
        while index < content.len() {
            if self.starts[usize::from(content[index])]
                && let Some((find, replace)) = self
                    .texts
                    .iter()
                    .find(|(find, _)| content[index..].starts_with(find))
            {
                let out = out.get_or_insert_default();
                out.extend_from_slice(&content[copied..index]);
                out.extend_from_slice(replace);
                index += find.len();
                copied = index;
            } else {
                index += 1;
            }
        }
        if let Some(out) = &mut out {
            out.extend_from_slice(&content[copied..]);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn globs_follow_gitignore() {
        for (pattern, path, expected) in [
            ("*.log", "a.log", true),
            ("*.log", "x/y/a.log", true),
            ("*.log", "x/a.logs", false),
            ("/*.log", "a.log", true),
            ("/*.log", "x/a.log", false),
            ("x/*.log", "x/a.log", true),
            ("x/*.log", "x/y/a.log", false),
            ("x/**/a.log", "x/a.log", true),
            ("x/**/a.log", "x/y/z/a.log", true),
            ("x/**/*.log", "x/y/z/b.a.log", true),
            ("x/**/y*z/b", "x/y1/a/y2z/b", true),
            ("**/a", "a", true),
            ("**/a", "x/y/a", true),
            ("x/**", "x/y/a", true),
            ("x/**", "x", false),
            ("a?c", "abc", true),
            ("a?c", "a/c", false),
            ("a[b-d]e", "ace", true),
            ("a[!b-d]e", "ace", false),
            ("a[]]e", "a]e", true),
            ("a[b-[]e", "abe", true),
            ("[[:digit:]_]*", "2024", true),
            ("[[:digit:]_]*", "d", false),
            ("[![:digit:]]", "2", false),
            ("[[:nothing:]]", "n", false),
            ("x/***/a", "x/a", true),
            ("a\\*", "a*", true),
            ("a\\*", "ab", false),
            ("é*", "été", true),
            ("[", "[", false),
            ("*a*b*c", "xxaxxbxxbxxc", true),
            ("*a*b*c", "xxaxxcxxb", false),
        ] {
            let glob = PathGlob::new(pattern).unwrap();
            assert_eq!(
                glob.matches(path.as_bytes(), false),
                expected,
                "{pattern} {path}"
            );
        }
        assert!(PathGlob::new("dir/").unwrap().matches(b"x/dir", true));
        assert!(!PathGlob::new("dir/").unwrap().matches(b"x/dir", false));
        assert!(PathGlob::new("").is_err());
        assert!(PathGlob::new("/").is_err());
    }

    #[test]
    fn replacing_in_one_pass() {
        let text = |find: &str, replace: Option<&str>| TextReplacement {
            find: Secret::new(find),
            replace: replace.map(Secret::new),
        };
        let replacer = Replacer::new(&[
            text("key", Some("password")),
            text("password", None),
            text("password1", Some("")),
        ])
        .unwrap();
        assert_eq!(replacer.replace(b"nothing"), None);
        assert_eq!(
            replacer
                .replace(b"\xffkey password1 password pass")
                .unwrap(),
            b"\xffpassword  ***REMOVED*** pass"
        );
        assert!(Replacer::new(&[text("", None)]).is_err());
        assert!(Replacer::new(&[text("a", Some("bab"))]).is_err());
    }

    #[test]
    fn secrets_are_not_shown() {
        let secret = TextReplacement {
            find: Secret::new("hunter2"),
            replace: None,
        };
        assert!(!format!("{secret:?}").contains("hunter2"));
    }
}
