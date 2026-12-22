//! Removing credentials from what is shown or logged.

const MASK: &str = "***";

/// Prefixes of the access tokens of the supported platforms.
const TOKEN_PREFIXES: [&str; 9] = [
    "ghp_",
    "gho_",
    "ghu_",
    "ghs_",
    "ghr_",
    "github_pat_",
    "glpat-",
    "gloas-",
    "gldt-",
];

/// Masks credentials in URLs, HTTP authorization headers, and well-known access tokens.
pub fn redact(text: &str) -> String {
    redact_tokens(&redact_authorization(&redact_urls(text)))
}

/// `https://token@host` and `https://user:password@host` lose everything before the `@`, since
/// tokens are used as user names too. In other URLs the user name is not a secret.
fn redact_urls(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(position) = rest.find("://") {
        let (before, after) = rest.split_at(position + 3);
        out.push_str(before);
        let authority = after
            .find(|c: char| {
                c == '/'
                    || c == '\\'
                    || c == '?'
                    || c == '#'
                    || c.is_whitespace()
                    || "'\"<>".contains(c)
            })
            .unwrap_or(after.len());
        // The last `@` ends the credentials: a badly encoded password may contain others.
        if let Some(at) = after[..authority].rfind('@') {
            let is_http = before.ends_with("http://") || before.ends_with("https://");
            match after[..at].split_once(':') {
                Some((user, _)) if !is_http => {
                    out.push_str(user);
                    out.push(':');
                    out.push_str(MASK);
                }
                None if !is_http => out.push_str(&after[..at]),
                _ => out.push_str(MASK),
            }
            rest = &after[at..];
        } else {
            rest = after;
        }
    }
    out.push_str(rest);
    out
}

/// Masks what follows `Authorization:` and similar headers, up to the end of the line.
fn redact_authorization(text: &str) -> String {
    const HEADERS: [&str; 3] = ["authorization:", "private-token:", "x-api-key:"];
    let mut out = String::with_capacity(text.len());
    for line in text.split_inclusive('\n') {
        let lower = line.to_ascii_lowercase();
        let header = HEADERS
            .iter()
            .filter_map(|header| lower.find(header).map(|start| start + header.len()))
            .min();
        match header {
            Some(end) => {
                out.push_str(&line[..end]);
                out.push(' ');
                out.push_str(MASK);
                if line.ends_with('\n') {
                    out.push('\n');
                }
            }
            None => out.push_str(line),
        }
    }
    out
}

fn redact_tokens(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some((start, prefix)) = TOKEN_PREFIXES
        .iter()
        .filter_map(|prefix| rest.find(prefix).map(|start| (start, *prefix)))
        .min_by_key(|(start, _)| *start)
    {
        let body = start + prefix.len();
        let length = rest[body..]
            .find(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-' && c != '.')
            .unwrap_or(rest.len() - body);
        out.push_str(&rest[..body]);
        // Short words are not tokens.
        if length >= 16 {
            out.push_str(MASK);
        } else {
            out.push_str(&rest[body..body + length]);
        }
        rest = &rest[body + length..];
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls() {
        for (text, expected) in [
            ("https://github.com/a/b", "https://github.com/a/b"),
            ("https://user:s3cret@host/a", "https://***@host/a"),
            ("https://TOKEN@host/a", "https://***@host/a"),
            (
                "fatal: 'https://u:p@ss@host/a' x@y",
                "fatal: 'https://***@host/a' x@y",
            ),
            ("ssh://git@host/a", "ssh://git@host/a"),
            ("ssh://git:pw@host/a", "ssh://git:***@host/a"),
            ("https://host/a?m=x@y", "https://host/a?m=x@y"),
            (
                "a http://u:p@h b https://u:p@h/",
                "a http://***@h b https://***@h/",
            ),
            ("git@github.com:a/b", "git@github.com:a/b"),
        ] {
            assert_eq!(redact(text), expected);
        }
    }

    #[test]
    fn headers_and_tokens() {
        assert_eq!(
            redact("-c http.extraHeader=Authorization: Basic abc=\nnext"),
            "-c http.extraHeader=Authorization: ***\nnext"
        );
        assert_eq!(
            redact("x glpat-abcdefghij0123456789 y ghp_short"),
            "x glpat-*** y ghp_short"
        );
    }
}
