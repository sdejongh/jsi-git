//! Looking at the internals: objects, refs, the index, and the storage of refs.
//!
//! Restore points (`refs/jsi-git/`) are neither listed nor changed.
//!
//! **Destructive**: [`update_ref`], [`delete_ref`], [`set_symbolic_ref`] and
//! [`delete_symbolic_ref`] can lose commits; [`migrate_ref_format`] rewrites the ref storage. The
//! caller takes a restore point first.
//!
//! Changing refs runs the `reference-transaction` hook.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, GitErrorKind, Result},
    path::RepoPath,
    refs::parse_records,
    repo::{self, RefFormat},
    runner::{Feature, Git},
    text,
    validate::{FullRefName, Revision, checked_string, no_nul},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ObjectKind {
    Commit,
    Tree,
    Blob,
    Tag,
}

impl ObjectKind {
    fn parse(name: &str) -> Result<Self> {
        Ok(match name {
            "commit" => Self::Commit,
            "tree" => Self::Tree,
            "blob" => Self::Blob,
            "tag" => Self::Tag,
            _ => return Err(GitError::parse("an object type", name)),
        })
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Commit => "commit",
            Self::Tree => "tree",
            Self::Blob => "blob",
            Self::Tag => "tag",
        }
    }
}

/// Who made a commit or a tag, as recorded.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ObjectActor {
    pub name: String,
    pub email: String,
    /// Seconds since the Unix epoch.
    pub time: i64,
    /// Such as `+0100`.
    pub offset: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ObjectTreeEntry {
    /// Such as `100644`, or `160000` for a submodule.
    pub mode: String,
    pub kind: ObjectKind,
    pub oid: String,
    /// `None` for trees and submodules.
    pub size: Option<u64>,
    /// A name in its tree, not a path from the root.
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum ObjectContent {
    Commit {
        tree: String,
        parents: Vec<String>,
        author: Option<ObjectActor>,
        committer: Option<ObjectActor>,
        /// Whether it carries a signature. Not verified here.
        is_signed: bool,
        message: String,
    },
    Tree {
        entries: Vec<ObjectTreeEntry>,
    },
    Tag {
        object: String,
        kind: ObjectKind,
        name: String,
        tagger: Option<ObjectActor>,
        is_signed: bool,
        message: String,
    },
    Blob {
        is_binary: bool,
        /// Empty for a binary blob.
        text: String,
        /// Only the start of the blob is shown.
        truncated: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ObjectDetail {
    pub oid: String,
    pub kind: ObjectKind,
    pub size: u64,
    pub content: ObjectContent,
}

/// How much of a blob is read.
const BLOB_LIMIT: usize = 1024 * 1024;

/// The id, type and size of the object a revision names, without going through tags.
async fn resolve_object(git: &Git, revision: &Revision) -> Result<(String, ObjectKind, u64)> {
    let output = git
        .read("cat-file")
        .arg("--batch-check=%(objectname) %(objecttype) %(objectsize)")
        .stdin(format!("{revision}\n"))
        .run()
        .await?
        .text();
    let words: Vec<&str> = output.split(' ').collect();
    match words[..] {
        [oid, kind, size] if ObjectKind::parse(kind).is_ok() => Ok((
            oid.to_owned(),
            ObjectKind::parse(kind)?,
            size.parse()
                .map_err(|_| GitError::parse("an object size", size))?,
        )),
        _ => Err(GitError::new(
            GitErrorKind::RevisionNotFound,
            format!("'{revision}' does not name an object"),
        )),
    }
}

/// An object and its parsed content.
pub async fn object(git: &Git, revision: &Revision) -> Result<ObjectDetail> {
    let (oid, kind, size) = resolve_object(git, revision).await?;
    let content = match kind {
        ObjectKind::Tree => ObjectContent::Tree {
            entries: tree_entries(git, &oid).await?,
        },
        _ => {
            let limit = if kind == ObjectKind::Blob {
                BLOB_LIMIT
            } else {
                usize::MAX
            };
            let output = git
                .read("cat-file")
                .arg(kind.as_str())
                .rev(&oid)
                .max_stdout(limit)
                .run()
                .await?;
            match kind {
                ObjectKind::Commit => parse_commit(&output.stdout)?,
                ObjectKind::Tag => parse_tag(&output.stdout)?,
                _ => {
                    let is_binary = output.stdout.iter().take(8000).any(|byte| *byte == 0);
                    ObjectContent::Blob {
                        is_binary,
                        text: if is_binary {
                            String::new()
                        } else {
                            text::lossy(&output.stdout)
                        },
                        truncated: output.truncated,
                    }
                }
            }
        }
    };
    Ok(ObjectDetail {
        oid,
        kind,
        size,
        content,
    })
}

/// An object as `cat-file <type>` prints it, to edit it with [`crate::replace::edit`]. Fails for a
/// tree, and for what is not text or is too long: editing it would damage it.
pub async fn object_text(git: &Git, revision: &Revision) -> Result<String> {
    let (oid, kind, _) = resolve_object(git, revision).await?;
    if kind == ObjectKind::Tree {
        return Err(GitError::invalid("a tree cannot be edited as text"));
    }
    let output = git
        .read("cat-file")
        .arg(kind.as_str())
        .rev(&oid)
        .max_stdout(BLOB_LIMIT)
        .run()
        .await?;
    match String::from_utf8(output.stdout) {
        Ok(text) if !output.truncated && !text.contains('\0') => Ok(text),
        _ => Err(GitError::invalid(
            "this object is too long, or is not UTF-8 text",
        )),
    }
}

async fn tree_entries(git: &Git, oid: &str) -> Result<Vec<ObjectTreeEntry>> {
    let output = git
        .read("ls-tree")
        .args(["-z", "--long", "--full-tree"])
        .rev(oid)
        .run()
        .await?;
    output
        .nul_fields()
        .map(|record| {
            let invalid = || GitError::parse("a tree", text::lossy(record));
            let tab = record
                .iter()
                .position(|byte| *byte == b'\t')
                .ok_or_else(invalid)?;
            let head = text::lossy(&record[..tab]);
            let words: Vec<&str> = head.split_whitespace().collect();
            let [mode, kind, oid, size] = words[..] else {
                return Err(invalid());
            };
            Ok(ObjectTreeEntry {
                mode: mode.to_owned(),
                kind: ObjectKind::parse(kind)?,
                oid: oid.to_owned(),
                size: size.parse().ok(),
                name: text::escape(&record[tab + 1..]),
            })
        })
        .collect()
}

/// The headers of a commit or tag, and its message.
fn headers(content: &[u8]) -> (Vec<(String, String)>, String) {
    let content = text::lossy(content);
    let (head, message) = content.split_once("\n\n").unwrap_or((&content, ""));
    let mut headers: Vec<(String, String)> = Vec::new();
    for line in head.lines() {
        match (line.strip_prefix(' '), headers.last_mut()) {
            // A header of several lines, such as a signature.
            (Some(more), Some((_, value))) => {
                value.push('\n');
                value.push_str(more);
            }
            _ => {
                let (name, value) = line.split_once(' ').unwrap_or((line, ""));
                headers.push((name.to_owned(), value.to_owned()));
            }
        }
    }
    (headers, message.to_owned())
}

fn signature(value: &str) -> Option<ObjectActor> {
    let (name, rest) = value.split_once('<')?;
    let (email, date) = rest.rsplit_once('>')?;
    let mut date = date.split_whitespace();
    Some(ObjectActor {
        name: name.trim_end().to_owned(),
        email: email.to_owned(),
        time: date.next()?.parse().ok()?,
        offset: date.next()?.to_owned(),
    })
}

fn parse_commit(content: &[u8]) -> Result<ObjectContent> {
    let (headers, message) = headers(content);
    let value = |name: &str| {
        headers
            .iter()
            .find(|(header, _)| header == name)
            .map(|(_, value)| value.as_str())
    };
    Ok(ObjectContent::Commit {
        tree: value("tree")
            .ok_or_else(|| GitError::parse("a commit", "no tree"))?
            .to_owned(),
        parents: headers
            .iter()
            .filter(|(header, _)| header == "parent")
            .map(|(_, value)| value.clone())
            .collect(),
        author: value("author").and_then(signature),
        committer: value("committer").and_then(signature),
        is_signed: value("gpgsig").is_some() || value("gpgsig-sha256").is_some(),
        message,
    })
}

fn parse_tag(content: &[u8]) -> Result<ObjectContent> {
    let (headers, message) = headers(content);
    let value = |name: &str| {
        headers
            .iter()
            .find(|(header, _)| header == name)
            .map(|(_, value)| value.as_str())
            .ok_or_else(|| GitError::parse("a tag", format!("no {name}")))
    };
    // The signature of a tag ends its message.
    let signed_at = [
        "-----BEGIN PGP SIGNATURE-----",
        "-----BEGIN SSH SIGNATURE-----",
        "-----BEGIN SIGNED MESSAGE-----",
    ]
    .iter()
    .find_map(|mark| message.find(mark));
    Ok(ObjectContent::Tag {
        object: value("object")?.to_owned(),
        kind: ObjectKind::parse(value("type")?)?,
        name: value("tag")?.to_owned(),
        tagger: value("tagger").ok().and_then(signature),
        is_signed: signed_at.is_some(),
        message: message[..signed_at.unwrap_or(message.len())].to_owned(),
    })
}

/// What `rev-parse` makes of an expression.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RevisionEvaluation {
    pub oid: String,
    pub short_oid: String,
    pub kind: ObjectKind,
    /// The ref it names, such as `refs/heads/main` for `main`.
    pub full_ref: Option<String>,
}

pub async fn evaluate(git: &Git, revision: &Revision) -> Result<RevisionEvaluation> {
    let (oid, kind, _) = resolve_object(git, revision).await?;
    let short_oid = git
        .read("rev-parse")
        .arg("--short")
        .rev(&oid)
        .run()
        .await?
        .text();
    let full = git
        .read("rev-parse")
        .args(["--symbolic-full-name", "--verify", "--quiet"])
        .rev(revision)
        .output()
        .await?;
    // With `--end-of-options`, rev-parse echoes it.
    let full_ref = text::lossy(&full.stdout)
        .lines()
        .rfind(|line| line.starts_with("refs/"))
        .map(str::to_owned);
    Ok(RevisionEvaluation {
        oid,
        short_oid,
        kind,
        full_ref,
    })
}

checked_string!(
    /// A pattern of `for-each-ref`, such as `refs/heads` or `refs/tags/v*`.
    RefPattern,
    "ref pattern",
    |pattern| {
        if pattern.is_empty() || pattern.starts_with('-') {
            return Err("it is empty or starts with '-'");
        }
        if pattern.chars().any(char::is_control) {
            return Err("it contains a control character");
        }
        Ok(())
    }
);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct InspectedRef {
    pub name: String,
    pub oid: String,
    pub kind: ObjectKind,
    /// The ref a symbolic ref points to.
    pub symbolic_target: Option<String>,
    /// The object an annotated tag leads to.
    pub peeled: Option<String>,
}

/// The refs that match any of the patterns, all of them without patterns.
pub async fn refs(git: &Git, patterns: &[RefPattern]) -> Result<Vec<InspectedRef>> {
    let output = git
        .read("for-each-ref")
        .args([
            "--format=%(refname)%00%(objectname)%00%(objecttype)%00%(symref)%00%(*objectname)%00",
        ])
        .revs(patterns)
        .run()
        .await?;
    let mut entries = parse_records(&output, |name, fields| {
        let name = text::escape(name);
        let oid = fields.next_string()?;
        let kind = ObjectKind::parse(fields.next_str()?)?;
        let symbolic = fields.next()?;
        let peeled = fields.next_str()?;
        Ok(InspectedRef {
            name,
            oid,
            kind,
            symbolic_target: (!symbolic.is_empty()).then(|| text::escape(symbolic)),
            peeled: (!peeled.is_empty()).then(|| peeled.to_owned()),
        })
    })?;
    // `--exclude` needs git 2.42.
    entries.retain(|entry| not_reserved(&entry.name).is_ok());
    Ok(entries)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct IndexEntry {
    pub path: RepoPath,
    pub mode: String,
    pub oid: String,
    /// 0 normally; 1 base, 2 ours, 3 theirs for a conflict.
    pub stage: u8,
    pub assume_unchanged: bool,
    pub skip_worktree: bool,
    pub intent_to_add: bool,
}

/// The entries of the index, of the given files or all of them.
pub async fn index_entries(git: &Git, paths: &[RepoPath]) -> Result<Vec<IndexEntry>> {
    // Tracked in the worktree but absent from the index: only announced for addition.
    // On a copy: `git diff` would lock the index to refresh it.
    let (compared, _index) = git.with_index_copy().await?;
    let added = compared
        .read("diff")
        .args([
            "--name-only",
            "--diff-filter=A",
            "--no-renames",
            "--no-relative",
            "-z",
        ])
        .run()
        .await?;
    let added: std::collections::HashSet<&[u8]> = added.nul_fields().collect();
    let mut cmd = git
        .read("ls-files")
        // `-v` marks entries: `S` for skip-worktree, lower case for assume-unchanged.
        .args(["-z", "--stage", "-v"]);
    if !paths.is_empty() {
        // More than a command line holds would need several calls; the UI asks for a few.
        cmd = cmd.paths(paths);
    }
    let output = cmd.run().await?;
    output
        .nul_fields()
        .map(|record| {
            let invalid = || GitError::parse("the index", text::lossy(record));
            let tab = record
                .iter()
                .position(|byte| *byte == b'\t')
                .ok_or_else(invalid)?;
            let head = text::lossy(&record[..tab]);
            let words: Vec<&str> = head.split(' ').collect();
            let [tag, mode, oid, stage] = words[..] else {
                return Err(invalid());
            };
            let path = &record[tab + 1..];
            Ok(IndexEntry {
                path: RepoPath::from_git(path),
                mode: mode.to_owned(),
                oid: oid.to_owned(),
                stage: stage.parse().map_err(|_| invalid())?,
                assume_unchanged: tag.chars().all(|c| c.is_ascii_lowercase()),
                skip_worktree: tag.eq_ignore_ascii_case("s"),
                intent_to_add: added.contains(path),
            })
        })
        .collect()
}

/// What a ref must be for a change to happen.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum ExpectedRef {
    /// Whatever it is.
    #[default]
    Any,
    /// It must not exist.
    Absent,
    /// It must point here, as last displayed. Otherwise the change fails with
    /// [`GitErrorKind::StaleDiff`].
    At { oid: Revision },
}

fn not_reserved(name: &str) -> Result<()> {
    if name == "refs/jsi-git" || name.starts_with("refs/jsi-git/") {
        return Err(GitError::invalid("refs/jsi-git/ holds the restore points"));
    }
    Ok(())
}

/// Points a ref at an object. **Destructive.**
pub async fn update_ref(
    git: &Git,
    name: &FullRefName,
    target: &Revision,
    expected: &ExpectedRef,
    reflog_message: Option<&str>,
) -> Result<()> {
    not_reserved(name.as_str())?;
    let (oid, ..) = resolve_object(git, target).await?;
    let mut cmd = git.write("update-ref").arg("--no-deref");
    if let Some(message) = reflog_message.filter(|message| !message.is_empty()) {
        cmd = cmd.arg("-m").arg(no_nul("the message", message)?);
    }
    cmd = cmd.arg(name).arg(oid);
    cmd = match expected {
        ExpectedRef::Any => cmd,
        ExpectedRef::Absent => cmd.arg(""),
        ExpectedRef::At { oid } => cmd.arg(oid),
    };
    cmd.run().await?;
    Ok(())
}

/// **Destructive.**
pub async fn delete_ref(git: &Git, name: &FullRefName, expected: Option<&Revision>) -> Result<()> {
    not_reserved(name.as_str())?;
    let mut cmd = git.write("update-ref").args(["--no-deref", "-d"]).arg(name);
    if let Some(oid) = expected {
        cmd = cmd.arg(oid);
    }
    cmd.run().await?;
    Ok(())
}

checked_string!(
    /// `HEAD`, or the full name of a ref.
    SymbolicRefName,
    "symbolic ref",
    |name| {
        if name == "HEAD" || crate::validate::FullRefName::new(name).is_ok() {
            Ok(())
        } else {
            Err("HEAD or a name starting with refs/ is expected")
        }
    }
);

/// The ref a symbolic ref points to, or `None` if it is not symbolic.
pub async fn symbolic_ref(git: &Git, name: &SymbolicRefName) -> Result<Option<String>> {
    let output = git
        .read("symbolic-ref")
        .arg("--quiet")
        .rev(name)
        .ok_codes(&[0, 1])
        .run()
        .await?;
    Ok(output
        .success()
        .then(|| text::escape(output.stdout.trim_ascii_end())))
}

/// Makes `name` point to `target`, which need not exist. The worktree and the index do not change.
/// **Destructive.**
pub async fn set_symbolic_ref(
    git: &Git,
    name: &SymbolicRefName,
    target: &FullRefName,
) -> Result<()> {
    not_reserved(name.as_str())?;
    not_reserved(target.as_str())?;
    git.write("symbolic-ref")
        .revs([name.as_str(), target.as_str()])
        .run()
        .await?;
    Ok(())
}

/// **Destructive.** `HEAD` cannot be deleted.
pub async fn delete_symbolic_ref(git: &Git, name: &SymbolicRefName) -> Result<()> {
    not_reserved(name.as_str())?;
    if name.as_str() == "HEAD" {
        return Err(GitError::invalid("HEAD cannot be deleted"));
    }
    git.write("symbolic-ref")
        .arg("--delete")
        .rev(name)
        .run()
        .await?;
    Ok(())
}

pub async fn ref_format(git: &Git) -> Result<RefFormat> {
    Ok(repo::open(git).await?.info.ref_format)
}

/// Converts the storage of refs, and returns what git prints. With `dry_run`, only checks that it
/// can be done. Needs git 2.49. **Destructive**: run it alone, with no other program using the
/// repository.
pub async fn migrate_ref_format(git: &Git, format: RefFormat, dry_run: bool) -> Result<String> {
    git.require(Feature::RefsMigrate)?;
    let format = match format {
        RefFormat::Files => "files",
        RefFormat::Reftable => "reftable",
    };
    let output = git
        .write("refs")
        .arg("migrate")
        .arg(format!("--ref-format={format}"))
        .arg_if(dry_run, "--dry-run")
        .run()
        .await?;
    Ok(output.text())
}
