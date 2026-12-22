//! Parser of patches in git's format. Keeps the exact bytes, which [`crate::stage`] needs to build
//! other patches; [`super`] turns the result into what the UI displays.

use crate::{
    error::{GitError, Result},
    parse::split_once,
    path::RepoPath,
};

/// The part of a patch about one file.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct FilePatch<'a> {
    /// `None` for a new file.
    pub old_path: Option<RepoPath>,
    /// `None` for a deleted file.
    pub new_path: Option<RepoPath>,
    pub is_rename: bool,
    pub is_copy: bool,
    /// Modes are `None` where the file does not exist, or when a combined patch does not tell.
    pub old_mode: Option<&'a str>,
    pub new_mode: Option<&'a str>,
    pub old_oid: Option<&'a str>,
    pub new_oid: Option<&'a str>,
    pub is_binary: bool,
    /// 1 for an ordinary patch, more for a combined one.
    pub parent_count: usize,
    pub hunks: Vec<Hunk<'a>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Hunk<'a> {
    /// One range per parent.
    pub old: Vec<LineRange>,
    pub new: LineRange,
    /// The function or section the hunk is in, as guessed by git.
    pub heading: &'a [u8],
    pub lines: Vec<Line<'a>>,
}

/// As written in the header of a hunk: when `count` is 0, `start` is the line before.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct LineRange {
    pub start: u32,
    pub count: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Line<'a> {
    /// ` `, `+` or `-`, for each parent.
    pub marks: &'a [u8],
    /// Without the final `\n`.
    pub content: &'a [u8],
    /// Whether the line ends with `\n`. Only the last line of a file can lack it.
    pub has_newline: bool,
}

/// Parses all the files of a patch. Text around them, such as the message of an email, is ignored.
pub(crate) fn parse(patch: &[u8]) -> Result<Vec<FilePatch<'_>>> {
    let mut parser = Parser {
        lines: patch
            .split_inclusive(|byte| *byte == b'\n')
            .map(|line| line.strip_suffix(b"\n").unwrap_or(line))
            .peekable(),
    };
    let mut files = Vec::new();
    while let Some(line) = parser.lines.next() {
        if let Some(names) = line.strip_prefix(b"diff --git ") {
            files.push(parser.file(names)?);
        } else if let Some(name) = line
            .strip_prefix(b"diff --cc ")
            .or_else(|| line.strip_prefix(b"diff --combined "))
        {
            files.push(parser.combined_file(name)?);
        }
    }
    Ok(files)
}

struct Parser<'a, I: Iterator<Item = &'a [u8]>> {
    lines: std::iter::Peekable<I>,
}

impl<'a, I: Iterator<Item = &'a [u8]>> Parser<'a, I> {
    fn file(&mut self, names: &'a [u8]) -> Result<FilePatch<'a>> {
        // Only files without content changes (empty, or only their mode changes) need these.
        let common = same_name(names);
        let mut file = FilePatch {
            old_path: common.clone(),
            new_path: common,
            parent_count: 1,
            ..FilePatch::default()
        };
        self.header(&mut file)?;
        self.hunks(&mut file)?;
        Ok(file)
    }

    fn combined_file(&mut self, name: &'a [u8]) -> Result<FilePatch<'a>> {
        let path = Some(RepoPath::from_git(unquote(name)));
        let mut file = FilePatch {
            old_path: path.clone(),
            new_path: path,
            parent_count: 2,
            ..FilePatch::default()
        };
        self.header(&mut file)?;
        self.hunks(&mut file)?;
        Ok(file)
    }

    /// Reads the lines between `diff --git` and the first hunk.
    fn header(&mut self, file: &mut FilePatch<'a>) -> Result<()> {
        let is_combined = file.parent_count > 1;
        while let Some(line) = self
            .lines
            .next_if(|line| !line.starts_with(b"@@") && !line.starts_with(b"diff --"))
        {
            let after = |prefix: &str| line.strip_prefix(prefix.as_bytes());
            if let Some(mode) = after("old mode ") {
                file.old_mode = ascii(mode);
            } else if let Some(mode) = after("new mode ") {
                file.new_mode = ascii(mode);
            } else if let Some(mode) = after("new file mode ") {
                file.new_mode = ascii(mode);
                file.old_path = None;
            } else if let Some(mode) = after("deleted file mode ") {
                file.old_mode = if is_combined { None } else { ascii(mode) };
                file.new_path = None;
            } else if let Some(path) = after("rename from ") {
                file.is_rename = true;
                file.old_path = Some(RepoPath::from_git(unquote(path)));
            } else if let Some(path) = after("rename to ") {
                file.new_path = Some(RepoPath::from_git(unquote(path)));
            } else if let Some(path) = after("copy from ") {
                file.is_copy = true;
                file.old_path = Some(RepoPath::from_git(unquote(path)));
            } else if let Some(path) = after("copy to ") {
                file.new_path = Some(RepoPath::from_git(unquote(path)));
            } else if let Some(index) = after("index ") {
                // `<old>[,<old>...]..<new>[ <mode>]`
                let index =
                    ascii(index).ok_or_else(|| GitError::parse("a patch", line.escape_ascii()))?;
                let (oids, mode) = match index.split_once(' ') {
                    Some((oids, mode)) => (oids, Some(mode)),
                    None => (index, None),
                };
                let (old, new) = oids
                    .split_once("..")
                    .ok_or_else(|| GitError::parse("a patch", line.escape_ascii()))?;
                file.parent_count = old.split(',').count();
                if !is_combined {
                    file.old_oid = existing(old);
                }
                file.new_oid = existing(new);
                if mode.is_some() {
                    file.old_mode = mode;
                    file.new_mode = mode;
                }
            } else if let Some(path) = after("--- ") {
                if let Some(path) = side_path(path, b"a/") {
                    file.old_path = Some(path);
                }
            } else if let Some(path) = after("+++ ") {
                if let Some(path) = side_path(path, b"b/") {
                    file.new_path = Some(path);
                }
            } else if (line.starts_with(b"Binary files ") && line.ends_with(b" differ"))
                || line == b"GIT binary patch"
            {
                file.is_binary = true;
            }
        }
        Ok(())
    }

    fn hunks(&mut self, file: &mut FilePatch<'a>) -> Result<()> {
        while let Some(header) = self.lines.next_if(|line| line.starts_with(b"@@")) {
            let (old, new, heading) = parse_hunk_header(header)
                .ok_or_else(|| GitError::parse("a patch", header.escape_ascii()))?;
            let mut hunk = Hunk {
                old,
                new,
                heading,
                lines: Vec::new(),
            };
            self.lines(&mut hunk)?;
            file.parent_count = hunk.old.len();
            file.hunks.push(hunk);
        }
        Ok(())
    }

    /// Reads as many lines as the header announced: their content can look like anything.
    fn lines(&mut self, hunk: &mut Hunk<'a>) -> Result<()> {
        let parents = hunk.old.len();
        let mut old_left: Vec<u32> = hunk.old.iter().map(|range| range.count).collect();
        let mut new_left = hunk.new.count;
        loop {
            // Announces nothing by itself: it is about the line before.
            if self.lines.next_if(|line| line.starts_with(b"\\")).is_some() {
                if let Some(last) = hunk.lines.last_mut() {
                    last.has_newline = false;
                }
                continue;
            }
            if new_left == 0 && old_left.iter().all(|left| *left == 0) {
                return Ok(());
            }
            let line = self
                .lines
                .next()
                .ok_or_else(|| GitError::parse("a patch", "a hunk is cut short"))?;
            // Some tools strip the space of an empty context line.
            let (marks, content): (&[u8], &[u8]) = if line.is_empty() && parents == 1 {
                (b" ", line)
            } else if line.len() >= parents {
                line.split_at(parents)
            } else {
                return Err(GitError::parse("a patch", line.escape_ascii()));
            };
            if marks.iter().any(|mark| !b" +-".contains(mark)) {
                return Err(GitError::parse("a patch", line.escape_ascii()));
            }
            // In a combined patch, a removed line is marked `-` for the parents that had it, and
            // an added one `+` for those that did not.
            let is_removed = marks.contains(&b'-');
            let mut in_range = true;
            let mut take = |left: &mut u32| match left.checked_sub(1) {
                Some(rest) => *left = rest,
                None => in_range = false,
            };
            for (mark, left) in marks.iter().zip(&mut old_left) {
                if *mark == if is_removed { b'-' } else { b' ' } {
                    take(left);
                }
            }
            if !is_removed {
                take(&mut new_left);
            }
            if !in_range {
                return Err(GitError::parse(
                    "a patch",
                    "a hunk is longer than announced",
                ));
            }
            hunk.lines.push(Line {
                marks,
                content,
                has_newline: true,
            });
        }
    }
}

/// Parses `@@ -1,2 +3,4 @@ heading`, with one more `@` and one more range per additional parent.
fn parse_hunk_header(line: &[u8]) -> Option<(Vec<LineRange>, LineRange, &[u8])> {
    let ats = line.iter().take_while(|byte| **byte == b'@').count();
    let rest = line[ats..].strip_prefix(b" ")?;
    let mut old = Vec::with_capacity(ats - 1);
    let mut rest = rest;
    loop {
        let (word, after) = split_once(rest, b' ')?;
        let word = std::str::from_utf8(word).ok()?;
        rest = after;
        if let Some(range) = word.strip_prefix('-') {
            old.push(parse_range(range)?);
        } else {
            let new = parse_range(word.strip_prefix('+')?)?;
            let heading = rest.get(ats..)?;
            if old.len() + 1 != ats || !rest[..ats].iter().all(|byte| *byte == b'@') {
                return None;
            }
            return Some((old, new, heading.strip_prefix(b" ").unwrap_or(heading)));
        }
    }
}

fn parse_range(range: &str) -> Option<LineRange> {
    let (start, count) = range.split_once(',').unwrap_or((range, "1"));
    Some(LineRange {
        start: start.parse().ok()?,
        count: count.parse().ok()?,
    })
}

fn ascii(bytes: &[u8]) -> Option<&str> {
    std::str::from_utf8(bytes).ok()
}

/// Git writes only zeros for an object that does not exist.
fn existing(oid: &str) -> Option<&str> {
    oid.bytes().any(|byte| byte != b'0').then_some(oid)
}

/// Reads the path of a `---` or `+++` line. `None` for `/dev/null`.
fn side_path(path: &[u8], prefix: &[u8]) -> Option<RepoPath> {
    // A tab follows a name that contains spaces, after the quotes if there are some.
    let path = unquote(path.strip_suffix(b"\t").unwrap_or(path));
    if path == b"/dev/null" {
        return None;
    }
    Some(RepoPath::from_git(
        path.strip_prefix(prefix).unwrap_or(&path),
    ))
}

/// Finds the name in `a/<name> b/<name>`, when both are the same.
fn same_name(names: &[u8]) -> Option<RepoPath> {
    if names.starts_with(b"\"") {
        // The same name is quoted twice, so both halves have the same length.
        let half = &names[..names.len() / 2];
        let name = unquote(half);
        return Some(RepoPath::from_git(name.strip_prefix(b"a/")?));
    }
    // `a/` + name + ` b/` + name
    let length = names.len().checked_sub(5)? / 2;
    let first = names.get(2..2 + length)?;
    (names.starts_with(b"a/") && names.ends_with(first)).then(|| RepoPath::from_git(first))
}

/// Undoes the C-style quoting git applies to paths with special characters.
pub(crate) fn unquote(path: &[u8]) -> Vec<u8> {
    let Some(body) = path
        .strip_prefix(b"\"")
        .and_then(|path| path.strip_suffix(b"\""))
    else {
        return path.to_vec();
    };
    let mut out = Vec::with_capacity(body.len());
    let mut bytes = body.iter().copied();
    while let Some(byte) = bytes.next() {
        if byte != b'\\' {
            out.push(byte);
            continue;
        }
        let Some(escaped) = bytes.next() else { break };
        out.push(match escaped {
            b'a' => 0x07,
            b'b' => 0x08,
            b't' => b'\t',
            b'n' => b'\n',
            b'v' => 0x0b,
            b'f' => 0x0c,
            b'r' => b'\r',
            b'0'..=b'3' => {
                let mut value = escaped - b'0';
                for digit in bytes.by_ref().take(2) {
                    value = value.wrapping_mul(8).wrapping_add(digit.wrapping_sub(b'0'));
                }
                value
            }
            other => other,
        });
    }
    out
}

/// Writes a path the way [`unquote`] reads it, with a prefix.
pub(crate) fn quote(prefix: &str, path: &RepoPath) -> Vec<u8> {
    let mut out = Vec::with_capacity(path.as_bytes().len() + 4);
    out.push(b'"');
    for byte in prefix.bytes().chain(path.as_bytes().iter().copied()) {
        match byte {
            b'"' | b'\\' => out.extend([b'\\', byte]),
            0..=0x1f | 0x7f.. => out.extend(format!("\\{byte:03o}").bytes()),
            _ => out.push(byte),
        }
    }
    out.push(b'"');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn path(path: &str) -> Option<RepoPath> {
        Some(RepoPath::from_git(path))
    }

    #[test]
    fn quoting_is_reversible() {
        let odd = RepoPath::from_git(b"a \"b\"\\\n\t\xe9\x7f".to_vec());
        assert_eq!(unquote(&quote("", &odd)), odd.as_bytes());
        assert_eq!(unquote(b"plain \\n"), b"plain \\n");
        assert_eq!(unquote(br#""a\303\251\a""#), b"a\xc3\xa9\x07");
    }

    #[test]
    fn names_without_content_changes() {
        let patch = b"diff --git a/a b/c b/a b/c\nold mode 100644\nnew mode 100755\n\
            diff --git \"a/x\\ny\" \"b/x\\ny\"\nnew file mode 100644\nindex 0000000..e69de29\n";
        let files = parse(patch).unwrap();
        assert_eq!(files[0].new_path, path("a b/c"));
        assert_eq!(
            (files[0].old_mode, files[0].new_mode),
            (Some("100644"), Some("100755"))
        );
        assert_eq!(
            (&files[1].old_path, &files[1].new_path),
            (&None, &path("x\ny"))
        );
        assert_eq!(
            (files[1].old_oid, files[1].new_oid),
            (None, Some("e69de29"))
        );
    }

    #[test]
    fn content_that_looks_like_a_header() {
        let patch = b"diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n\
            --- a/f\n-@@ -1 +1 @@\n+++ b/f\n+diff --git a/f b/f\n";
        let files = parse(patch).unwrap();
        assert_eq!(files.len(), 1);
        let contents: Vec<_> = files[0].hunks[0]
            .lines
            .iter()
            .map(|line| line.content)
            .collect();
        assert_eq!(
            contents,
            [
                &b"-- a/f"[..],
                b"@@ -1 +1 @@",
                b"++ b/f",
                b"diff --git a/f b/f"
            ]
        );
    }

    #[test]
    fn combined_hunks() {
        let patch = b"diff --cc f\nindex 1,2..3\n--- a/f\n+++ b/f\n@@@ -1,2 -1,2 +1,3 @@@ head\n  \
            same\n- ours\n -theirs\n++both\n++new\n";
        let files = parse(patch).unwrap();
        let hunk = &files[0].hunks[0];
        assert_eq!(
            (files[0].parent_count, hunk.old.len(), hunk.lines.len()),
            (2, 2, 5)
        );
        assert_eq!(hunk.heading, b"head");
    }

    #[test]
    fn damaged_patches_are_errors() {
        for hunk in [
            "@@ -1,2 +1 @@\n a\n",
            "@@ -1 +1 @@\nxa\n",
            "@@ nonsense @@\n",
            "@@ -1 +1 @@\n+a\n+b\n-c\n",
        ] {
            let patch = format!("diff --git a/f b/f\n--- a/f\n+++ b/f\n{hunk}");
            assert!(parse(patch.as_bytes()).is_err(), "{hunk}");
        }
    }
}
