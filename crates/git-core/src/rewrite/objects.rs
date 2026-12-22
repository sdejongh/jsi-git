//! Reading, building and storing git objects without going through a worktree or an index.
//!
//! Objects are built in memory, where their ids are computed, then written together as a pack
//! that git itself checks and stores. So a history can be rewritten with a few commands, whatever
//! its length.

use std::{collections::HashSet, fmt, io::Write as _};

use flate2::{Compression, write::ZlibEncoder};
use sha1::Sha1;
use sha2::Sha256;

use crate::{
    error::{GitError, GitErrorKind, Result},
    parse::split_once,
    repo::ObjectFormat,
    runner::Git,
};

/// An object id, in either format.
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(super) struct Oid {
    bytes: [u8; 32],
    length: u8,
}

impl Oid {
    pub fn from_raw(raw: &[u8]) -> Result<Self> {
        if raw.len() != 20 && raw.len() != 32 {
            return Err(GitError::parse("an object id", raw.escape_ascii()));
        }
        let mut bytes = [0; 32];
        bytes[..raw.len()].copy_from_slice(raw);
        Ok(Self {
            bytes,
            length: raw.len() as u8,
        })
    }

    pub fn parse(hex: &[u8]) -> Result<Self> {
        let digit = |byte: u8| (byte as char).to_digit(16).map(|digit| digit as u8);
        let raw: Option<Vec<u8>> = hex
            .chunks(2)
            .map(|pair| match pair {
                [high, low] => Some(digit(*high)? << 4 | digit(*low)?),
                _ => None,
            })
            .collect();
        Self::from_raw(&raw.ok_or_else(|| GitError::parse("an object id", hex.escape_ascii()))?)
    }

    pub fn raw(&self) -> &[u8] {
        &self.bytes[..usize::from(self.length)]
    }
}

impl fmt::Display for Oid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.raw()
            .iter()
            .try_for_each(|byte| write!(f, "{byte:02x}"))
    }
}

impl fmt::Debug for Oid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(self, f)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Kind {
    Commit = 1,
    Tree = 2,
    Blob = 3,
    Tag = 4,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Commit => "commit",
            Self::Tree => "tree",
            Self::Blob => "blob",
            Self::Tag => "tag",
        }
    }
}

fn digest(format: ObjectFormat, parts: &[&[u8]]) -> Vec<u8> {
    fn with<D: sha1::Digest>(parts: &[&[u8]]) -> Vec<u8> {
        let mut hasher = D::new();
        for part in parts {
            hasher.update(part);
        }
        hasher.finalize().to_vec()
    }
    match format {
        ObjectFormat::Sha1 => with::<Sha1>(parts),
        ObjectFormat::Sha256 => with::<Sha256>(parts),
    }
}

/// How much is kept in memory before it is written, or read by one command.
const BATCH_BYTES: u64 = 32 * 1024 * 1024;
const BATCH_OBJECTS: usize = 20_000;

/// Fewer objects than this are stored one by one rather than as a pack, as fetch does.
const LOOSE_LIMIT: usize = 100;

/// The object database of a repository, and the objects waiting to be written to it.
pub(super) struct Objects {
    pub git: Git,
    pub format: ObjectFormat,
    pending: Vec<(Kind, Vec<u8>)>,
    pending_bytes: u64,
    /// Everything added since the start, so that nothing is written twice.
    added: HashSet<Oid>,
}

impl Objects {
    pub fn new(git: Git, format: ObjectFormat) -> Self {
        Self {
            git,
            format,
            pending: Vec::new(),
            pending_bytes: 0,
            added: HashSet::new(),
        }
    }

    pub fn id_of(&self, kind: Kind, data: &[u8]) -> Result<Oid> {
        let header = format!("{} {}\0", kind.as_str(), data.len());
        Oid::from_raw(&digest(self.format, &[header.as_bytes(), data]))
    }

    /// Adds an object, which git sees after the next [`flush`](Self::flush).
    pub fn add(&mut self, kind: Kind, data: Vec<u8>) -> Result<Oid> {
        let oid = self.id_of(kind, &data)?;
        if self.added.insert(oid) {
            self.pending_bytes += data.len() as u64;
            self.pending.push((kind, data));
        }
        Ok(oid)
    }

    pub fn empty_tree(&mut self) -> Result<Oid> {
        self.add(Kind::Tree, Vec::new())
    }

    /// Writes the pending objects if they take much memory.
    pub async fn flush_if_large(&mut self) -> Result<()> {
        if self.pending_bytes >= BATCH_BYTES {
            self.flush().await?;
        }
        Ok(())
    }

    pub async fn flush(&mut self) -> Result<()> {
        if self.pending.is_empty() {
            return Ok(());
        }
        let pending = std::mem::take(&mut self.pending);
        self.pending_bytes = 0;
        let count = pending.len();
        let format = self.format;
        let pack = tokio::task::spawn_blocking(move || pack(format, &pending))
            .await
            .map_err(|error| GitError::new(GitErrorKind::Io, error.to_string()))??;
        if count < LOOSE_LIMIT {
            self.git.write("unpack-objects").arg("-q").stdin(pack)
        } else {
            self.git.write("index-pack").arg("--stdin").stdin(pack)
        }
        .run()
        .await?;
        Ok(())
    }

    /// Reads objects of any number, in order. Reads a duplicate twice.
    pub async fn read(
        &self,
        oids: &[Oid],
        mut visit: impl FnMut(Oid, &[u8]) -> Result<()> + Send,
    ) -> Result<()> {
        for batch in oids.chunks(BATCH_OBJECTS) {
            self.read_batch(batch, &mut visit).await?;
        }
        Ok(())
    }

    /// Reads objects that can be large, whose sizes are known.
    pub async fn read_sized(
        &self,
        objects: &[(Oid, u64)],
        mut visit: impl FnMut(Oid, &[u8]) -> Result<()> + Send,
    ) -> Result<()> {
        let mut rest = objects;
        while !rest.is_empty() {
            let mut bytes = 0;
            let fitting = rest
                .iter()
                .take(BATCH_OBJECTS)
                .take_while(|(_, size)| {
                    bytes += size;
                    bytes <= BATCH_BYTES
                })
                .count()
                .max(1);
            let (batch, after) = rest.split_at(fitting);
            rest = after;
            let batch: Vec<Oid> = batch.iter().map(|(oid, _)| *oid).collect();
            self.read_batch(&batch, &mut visit).await?;
        }
        Ok(())
    }

    async fn read_batch(
        &self,
        oids: &[Oid],
        visit: &mut (impl FnMut(Oid, &[u8]) -> Result<()> + Send),
    ) -> Result<()> {
        let output = self
            .git
            .read("cat-file")
            .args(["--batch", "--buffer"])
            .stdin(lines(oids))
            .run()
            .await?;
        let mut rest = &output.stdout[..];
        for oid in oids {
            // `<id> <type> <size>`, then the content and a line break.
            let (header, after) = split_once(rest, b'\n').ok_or_else(|| missing(oid))?;
            let size: usize = header
                .rsplit(|byte| *byte == b' ')
                .next()
                .and_then(|size| std::str::from_utf8(size).ok()?.parse().ok())
                .ok_or_else(|| missing(oid))?;
            let content = after.get(..size).ok_or_else(|| missing(oid))?;
            visit(*oid, content)?;
            rest = after.get(size + 1..).unwrap_or_default();
        }
        Ok(())
    }

    /// The type and size of objects, `None` for those that do not exist.
    pub async fn info(&self, oids: &[Oid]) -> Result<Vec<Option<(String, u64)>>> {
        let output = self
            .git
            .read("cat-file")
            .args(["--batch-check=%(objecttype) %(objectsize)", "--buffer"])
            .stdin(lines(oids))
            .run()
            .await?;
        Ok(output
            .text()
            .lines()
            .map(|line| {
                let (kind, size) = line.split_once(' ')?;
                Some((kind.to_owned(), size.parse().ok()?))
            })
            .collect())
    }

    /// The commits reachable from `tips`, parents first.
    pub async fn history(&self, tips: &[Oid]) -> Result<Vec<Oid>> {
        self.rev_list(lines(tips), false).await
    }

    /// The commits reachable from `tips` that descend from `ancestor`, parents first. Without the
    /// ancestor itself.
    pub async fn descendants(&self, tips: &[Oid], ancestor: Oid) -> Result<Vec<Oid>> {
        let mut input = lines(tips);
        input.extend(format!("^{ancestor}\n").into_bytes());
        self.rev_list(input, true).await
    }

    async fn rev_list(&self, input: Vec<u8>, ancestry_path: bool) -> Result<Vec<Oid>> {
        let output = self
            .git
            .read("rev-list")
            .args(["--topo-order", "--reverse", "--stdin"])
            .arg_if(ancestry_path, "--ancestry-path")
            .stdin(input)
            .run()
            .await?;
        output
            .stdout
            .split(|byte| *byte == b'\n')
            .filter(|line| !line.is_empty())
            .map(Oid::parse)
            .collect()
    }
}

fn missing(oid: &Oid) -> GitError {
    GitError::new(
        GitErrorKind::CorruptRepository,
        format!("object {oid} is missing"),
    )
}

/// Going on without this parent would silently cut the history there.
pub(super) fn out_of_order(commit: &Oid, parent: &Oid) -> GitError {
    GitError::new(
        GitErrorKind::CorruptRepository,
        format!("git did not list commit {parent} before its child {commit}"),
    )
}

pub(super) fn lines(oids: &[Oid]) -> Vec<u8> {
    oids.iter()
        .flat_map(|oid| format!("{oid}\n").into_bytes())
        .collect()
}

/// Writes the format described in `gitformat-pack(5)`, version 2, without deltas.
fn pack(format: ObjectFormat, objects: &[(Kind, Vec<u8>)]) -> Result<Vec<u8>> {
    let count = u32::try_from(objects.len())
        .map_err(|_| GitError::new(GitErrorKind::Unsupported, "too many objects"))?;
    let mut out = b"PACK\0\0\0\x02".to_vec();
    out.extend(count.to_be_bytes());
    for (kind, data) in objects {
        // Type and low bits of the size, then 7 bits per byte.
        let mut size = data.len();
        let mut byte = (*kind as u8) << 4 | (size & 15) as u8;
        size >>= 4;
        while size > 0 {
            out.push(byte | 0x80);
            byte = (size & 0x7f) as u8;
            size >>= 7;
        }
        out.push(byte);
        let mut encoder = ZlibEncoder::new(&mut out, Compression::default());
        encoder.write_all(data)?;
        encoder.finish()?;
    }
    let checksum = digest(format, &[&out]);
    out.extend(checksum);
    Ok(out)
}

/// A commit or a tag. Keeps every byte, so what is not changed on purpose stays as it was.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Headed {
    /// Each one with its continuation lines, without the final line break.
    headers: Vec<Vec<u8>>,
    /// What follows the empty line, if there is one.
    pub body: Option<Vec<u8>>,
}

impl Headed {
    pub fn parse(data: &[u8]) -> Self {
        let mut headers: Vec<Vec<u8>> = Vec::new();
        let mut rest = data;
        while !rest.is_empty() {
            let (line, after) = split_once(rest, b'\n').unwrap_or((rest, b""));
            if line.is_empty() {
                return Self {
                    headers,
                    body: Some(after.to_vec()),
                };
            }
            match headers.last_mut() {
                Some(header) if line.starts_with(b" ") => {
                    header.push(b'\n');
                    header.extend_from_slice(line);
                }
                _ => headers.push(line.to_vec()),
            }
            rest = after;
        }
        Self {
            headers,
            body: None,
        }
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::new();
        for header in &self.headers {
            out.extend_from_slice(header);
            out.push(b'\n');
        }
        if let Some(body) = &self.body {
            out.push(b'\n');
            out.extend_from_slice(body);
        }
        out
    }

    pub fn get(&self, name: &str) -> Option<&[u8]> {
        self.headers.iter().find_map(|header| value(header, name))
    }

    pub fn oid(&self, name: &str) -> Result<Oid> {
        Oid::parse(
            self.get(name)
                .ok_or_else(|| GitError::parse("an object", format!("no {name}")))?,
        )
    }

    pub fn tree(&self) -> Result<Oid> {
        self.oid("tree")
    }

    pub fn parents(&self) -> Result<Vec<Oid>> {
        self.headers
            .iter()
            .filter_map(|header| value(header, "parent"))
            .map(Oid::parse)
            .collect()
    }

    /// Changes a header that exists.
    pub fn set(&mut self, name: &str, new: &[u8]) {
        if let Some(header) = self
            .headers
            .iter_mut()
            .find(|header| value(header, name).is_some())
        {
            *header = [name.as_bytes(), b" ", new].concat();
        }
    }

    pub fn remove(&mut self, name: &str) {
        self.headers.retain(|header| value(header, name).is_none());
    }

    pub fn set_parents(&mut self, parents: &[Oid]) {
        self.remove("parent");
        let position = self
            .headers
            .iter()
            .position(|header| value(header, "tree").is_some())
            .map_or(0, |tree| tree + 1);
        let lines = parents
            .iter()
            .map(|parent| format!("parent {parent}").into_bytes());
        self.headers.splice(position..position, lines);
    }

    /// Whether this commit is signed.
    pub fn is_signed(&self) -> bool {
        self.get("gpgsig").is_some() || self.get("gpgsig-sha256").is_some()
    }

    /// Removes the signature of a commit, which does not match any more.
    pub fn unsign(&mut self) {
        self.remove("gpgsig");
        self.remove("gpgsig-sha256");
    }

    /// Removes the signature of a tag, which ends its message. Returns whether there was one.
    pub fn unsign_tag(&mut self) -> bool {
        let mut was_signed = self.is_signed();
        self.unsign();
        if let Some(body) = &mut self.body
            && let Some(start) = tag_signature(body)
        {
            body.truncate(start);
            was_signed = true;
        }
        was_signed
    }

    /// The encoding of the names and of the message, if it is not UTF-8.
    pub fn legacy_encoding(&self) -> Option<&[u8]> {
        self.get("encoding").filter(|encoding| {
            !encoding.eq_ignore_ascii_case(b"utf-8") && !encoding.eq_ignore_ascii_case(b"utf8")
        })
    }
}

fn value<'a>(header: &'a [u8], name: &str) -> Option<&'a [u8]> {
    header.strip_prefix(name.as_bytes())?.strip_prefix(b" ")
}

/// Where the signature starts: like git, at the last line that looks like the start of one.
fn tag_signature(body: &[u8]) -> Option<usize> {
    const STARTS: [&[u8]; 4] = [
        b"-----BEGIN PGP SIGNATURE-----",
        b"-----BEGIN PGP MESSAGE-----",
        b"-----BEGIN SIGNED MESSAGE-----",
        b"-----BEGIN SSH SIGNATURE-----",
    ];
    let mut position = 0;
    let mut found = None;
    for line in body.split_inclusive(|byte| *byte == b'\n') {
        if STARTS.iter().any(|start| line.starts_with(start)) {
            found = Some(position);
        }
        position += line.len();
    }
    found
}

/// A person as written in commits and tags: `Name <email> 1700000000 +0100`. Keeps every byte, as
/// some tools wrote other spaces.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Ident {
    /// With the space that follows it.
    name: Vec<u8>,
    pub email: Vec<u8>,
    /// Seconds since the epoch and time zone, with the space before them.
    date: Vec<u8>,
}

impl Ident {
    /// `None` if it is damaged, as in some old commits.
    pub fn parse(value: &[u8]) -> Option<Self> {
        let end = value.iter().rposition(|byte| *byte == b'>')?;
        let start = value[..end].iter().position(|byte| *byte == b'<')?;
        Some(Self {
            name: value[..start].to_vec(),
            email: value[start + 1..end].to_vec(),
            date: value[end + 1..].to_vec(),
        })
    }

    pub fn name(&self) -> &[u8] {
        self.name.trim_ascii_end()
    }

    pub fn set_name(&mut self, name: &[u8]) {
        if name != self.name() {
            self.name = [name, b" "].concat();
        }
    }

    pub fn set_date(&mut self, date: &[u8]) {
        self.date = [b" ", date].concat();
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        [&self.name, &b"<"[..], &self.email, b">", &self.date].concat()
    }
}

/// One line of a tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Entry {
    pub mode: Mode,
    pub name: Vec<u8>,
    pub oid: Oid,
}

/// Octal digits as they are stored: old tools wrote some that git does not write any more.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(super) struct Mode {
    digits: [u8; 6],
    length: u8,
}

impl Mode {
    pub const TREE: Self = Self {
        digits: *b"40000\0",
        length: 5,
    };

    pub fn parse(digits: &[u8]) -> Result<Self> {
        let unexpected = || GitError::parse("a file mode", digits.escape_ascii());
        // Commands print a sixth digit for directories, which trees do not have.
        let mut stored = [0; 6];
        stored
            .get_mut(..digits.len())
            .ok_or_else(unexpected)?
            .copy_from_slice(digits);
        if digits.is_empty() || !digits.iter().all(|digit| (b'0'..=b'7').contains(digit)) {
            return Err(unexpected());
        }
        Ok(Self {
            digits: stored,
            length: digits.len() as u8,
        })
    }

    pub fn as_bytes(&self) -> &[u8] {
        &self.digits[..usize::from(self.length)]
    }

    pub fn is_tree(&self) -> bool {
        let digits = self.as_bytes();
        digits.strip_prefix(b"0").unwrap_or(digits) == b"40000"
    }

    pub fn is_link(&self) -> bool {
        self.as_bytes() == b"120000"
    }

    /// Whether the object is a file or a symbolic link, rather than a directory or a submodule.
    pub fn is_blob(&self) -> bool {
        !self.is_tree() && self.as_bytes() != b"160000"
    }
}

pub(super) fn parse_tree(format: ObjectFormat, data: &[u8]) -> Result<Vec<Entry>> {
    let id_length = match format {
        ObjectFormat::Sha1 => 20,
        ObjectFormat::Sha256 => 32,
    };
    let damaged = || GitError::new(GitErrorKind::CorruptRepository, "a tree is damaged");
    let mut entries = Vec::new();
    let mut rest = data;
    while !rest.is_empty() {
        let (mode, after) = split_once(rest, b' ').ok_or_else(damaged)?;
        let (name, after) = split_once(after, 0).ok_or_else(damaged)?;
        let oid = after.get(..id_length).ok_or_else(damaged)?;
        entries.push(Entry {
            mode: Mode::parse(mode)?,
            name: name.to_vec(),
            oid: Oid::from_raw(oid)?,
        });
        rest = &after[id_length..];
    }
    Ok(entries)
}

pub(super) fn write_tree(entries: &[Entry]) -> Vec<u8> {
    let mut out = Vec::new();
    for entry in entries {
        out.extend_from_slice(entry.mode.as_bytes());
        out.push(b' ');
        out.extend_from_slice(&entry.name);
        out.push(0);
        out.extend_from_slice(entry.oid.raw());
    }
    out
}

/// Puts entries in the order git requires, where directories sort as if their name ended with `/`.
pub(super) fn sort_tree(entries: &mut [Entry]) {
    entries.sort_by(compare);
}

pub(super) fn is_sorted(entries: &[Entry]) -> bool {
    entries.is_sorted_by(|a, b| compare(a, b).is_le())
}

fn compare(a: &Entry, b: &Entry) -> std::cmp::Ordering {
    fn key(entry: &Entry) -> impl Iterator<Item = u8> + '_ {
        let slash = entry.mode.is_tree().then_some(b'/');
        entry.name.iter().copied().chain(slash)
    }
    key(a).cmp(key(b))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commits_keep_every_byte() {
        for data in [
            &b"tree 1\nparent 2\nauthor a <b> 1 +0000\ncommitter a <b> 1 +0000\ngpgsig x\n y\n \n z\nencoding latin1\nodd\n\nmessage\xe9\n\nend"[..],
            b"tree 1\nauthor a <b> 1 +0000\n\n",
            b"tree 1\nauthor a <b> 1 +0000\n",
        ] {
            assert_eq!(Headed::parse(data).to_bytes(), data);
        }
    }

    #[test]
    fn signatures_are_removed_whole() {
        let mut commit = Headed::parse(b"tree 1\ngpgsig x\n y\n \n z\nencoding latin1\n\nm");
        assert!(commit.is_signed());
        commit.unsign();
        assert_eq!(commit.to_bytes(), b"tree 1\nencoding latin1\n\nm");
        let mut tag = Headed::parse(
            b"object 1\n\nm\n-----BEGIN SSH SIGNATURE-----\nx\n-----END SSH SIGNATURE-----\n",
        );
        assert!(tag.unsign_tag());
        assert_eq!(tag.to_bytes(), b"object 1\n\nm\n");
        assert!(!tag.unsign_tag());
    }

    #[test]
    fn idents() {
        let ident = Ident::parse(b"A B <a@b> 12 +0100").unwrap();
        assert_eq!(
            (ident.name(), &ident.email[..], &ident.date[..]),
            (&b"A B"[..], &b"a@b"[..], &b" 12 +0100"[..])
        );
        for data in [
            &b"A B <a@b> 12 +0100"[..],
            b"<a@b> 1 +0000",
            b"A  <a@b>  1 +0000",
        ] {
            assert_eq!(Ident::parse(data).unwrap().to_bytes(), data);
        }
        assert_eq!(Ident::parse(b"nobody"), None);
    }

    #[test]
    fn directories_sort_with_a_slash() {
        let oid = Oid::from_raw(&[1; 20]).unwrap();
        let entry = |mode: &[u8], name: &[u8]| Entry {
            mode: Mode::parse(mode).unwrap(),
            name: name.to_vec(),
            oid,
        };
        let mut entries = vec![
            entry(b"40000", b"a"),
            entry(b"100644", b"a.b"),
            entry(b"100644", b"a0"),
            entry(b"100644", b"a"),
        ];
        entries.remove(3);
        sort_tree(&mut entries);
        let names: Vec<_> = entries.iter().map(|entry| &entry.name[..]).collect();
        assert_eq!(names, [&b"a.b"[..], b"a", b"a0"]);
        assert_eq!(
            parse_tree(ObjectFormat::Sha1, &write_tree(&entries)).unwrap(),
            entries
        );
    }
}
