//! Small helpers shared by the parsers of git output.

use crate::error::{GitError, Result};

/// Reads the consecutive fields of a record, naming what is being read in errors.
pub(crate) struct Fields<'a, I> {
    what: &'static str,
    fields: I,
    _data: std::marker::PhantomData<&'a [u8]>,
}

impl<'a, I: Iterator<Item = &'a [u8]>> Fields<'a, I> {
    pub fn new(what: &'static str, fields: I) -> Self {
        Self {
            what,
            fields,
            _data: std::marker::PhantomData,
        }
    }

    /// The next field, if the output is not finished.
    pub fn maybe_next(&mut self) -> Option<&'a [u8]> {
        self.fields.next()
    }

    pub fn next(&mut self) -> Result<&'a [u8]> {
        self.fields
            .next()
            .ok_or_else(|| GitError::parse(self.what, "a field is missing"))
    }

    /// The next field, for values that are always ASCII such as ids, modes and numbers.
    pub fn next_str(&mut self) -> Result<&'a str> {
        let field = self.next()?;
        std::str::from_utf8(field).map_err(|_| GitError::parse(self.what, field.escape_ascii()))
    }

    /// Skips `skipped` fields and returns the following one.
    pub fn nth_after(&mut self, skipped: usize) -> Result<&'a [u8]> {
        for _ in 0..skipped {
            self.next()?;
        }
        self.next()
    }

    pub fn next_string(&mut self) -> Result<String> {
        self.next_str().map(str::to_owned)
    }
}

/// Splits at the first occurrence of a byte.
pub(crate) fn split_once(bytes: &[u8], separator: u8) -> Option<(&[u8], &[u8])> {
    let position = bytes.iter().position(|byte| *byte == separator)?;
    Some((&bytes[..position], &bytes[position + 1..]))
}
