//! Conversions between the bytes git handles and the strings the UI handles.

use crate::error::{GitError, Result};

/// For content that is only displayed: commit messages, diff lines, names of people.
pub fn lossy(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

/// For identifiers that come back to git: paths and ref names.
///
/// Valid UTF-8 is unchanged. Each other byte becomes NUL followed by two hexadecimal digits. NUL
/// cannot appear in a path or a ref, so the result is unambiguous and [`unescape`] is exact.
pub fn escape(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len());
    for chunk in bytes.utf8_chunks() {
        out.push_str(chunk.valid());
        for byte in chunk.invalid() {
            out.push_str(&format!("\0{byte:02x}"));
        }
    }
    out
}

/// The inverse of [`escape`].
pub fn unescape(text: &str) -> Result<Vec<u8>> {
    let mut parts = text.split('\0');
    let mut out = parts.next().unwrap_or_default().as_bytes().to_vec();
    for part in parts {
        let byte = part
            .get(..2)
            .filter(|hex| hex.bytes().all(|b| b.is_ascii_hexdigit()))
            .and_then(|hex| u8::from_str_radix(hex, 16).ok())
            .filter(|byte| !byte.is_ascii())
            .ok_or_else(|| GitError::invalid("NUL character in a path"))?;
        out.push(byte);
        out.extend_from_slice(&part.as_bytes()[2..]);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escaping_is_reversible() {
        for bytes in [
            &b"plain"[..],
            "é\n\"x\"".as_bytes(),
            b"caf\xe9.txt",
            b"\xff\xfe",
            b"\xc3",
            b"",
        ] {
            assert_eq!(unescape(&escape(bytes)).unwrap(), bytes);
        }
        assert_eq!(escape("é".as_bytes()), "é");
        assert_eq!(escape(b"\xe9a"), "\0e9a");
    }

    #[test]
    fn unescape_rejects_other_nuls() {
        for text in ["\0", "a\0", "a\0zz", "a\u{0}41", "\0+f", "\0é"] {
            assert!(unescape(text).is_err(), "{text:?}");
        }
    }
}
