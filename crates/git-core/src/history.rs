//! History beyond the list of commits of [`crate::log`]: of one file or of some lines, signatures,
//! statistics and names of commits.

use std::ffi::OsString;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    diff::{DiffHunk, patch, text_hunk},
    error::{GitError, Result},
    log::{COMMIT_FORMAT, Commit, commit_log, parse_commit},
    parse::{Fields, split_once},
    path::RepoPath,
    repo,
    runner::{Feature, Git},
    status::ChangeKind,
    text,
    validate::{Revision, no_nul},
};

const DEFAULT_LIMIT: u32 = 200;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct FileHistoryOptions {
    /// HEAD if not given.
    pub revision: Option<Revision>,
    #[ts(as = "Option<_>", optional)]
    pub skip: u32,
    /// 200 by default.
    pub limit: Option<u32>,
}

/// A commit that changed a file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FileRevision {
    pub commit: Commit,
    /// The path of the file in this commit.
    pub path: RepoPath,
    /// The previous path, if this commit renamed or copied it.
    pub original_path: Option<RepoPath>,
    pub change: ChangeKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FileHistoryPage {
    pub entries: Vec<FileRevision>,
    pub has_more: bool,
}

/// The commits that changed one file, following its renames. Merges are not listed.
pub async fn file_history(
    git: &Git,
    path: &RepoPath,
    options: &FileHistoryOptions,
) -> Result<FileHistoryPage> {
    let Some(start) = start(git, options.revision.as_ref()).await? else {
        return Ok(FileHistoryPage {
            entries: Vec::new(),
            has_more: false,
        });
    };
    let skip = options.skip as usize;
    let limit = options.limit.unwrap_or(DEFAULT_LIMIT) as usize;
    // `--skip` is unreliable with `--follow`: the pages are cut here.
    let output = commit_log(git)
        .args([
            "--follow",
            "--name-status",
            "--find-renames",
            "--no-relative",
        ])
        .arg(format!("--format=%x01{COMMIT_FORMAT}"))
        .arg(format!("--max-count={}", skip + limit + 1))
        .rev(start)
        .paths([path])
        .run()
        .await?;

    let mut fields = Fields::new("the history of a file", output.nul_fields());
    let mut entries = Vec::new();
    let mut next = fields.maybe_next();
    while let Some(field) = next {
        let oid = field
            .strip_prefix(b"\x01")
            .ok_or_else(|| GitError::parse("the history of a file", field.escape_ascii()))?;
        let commit = parse_commit(oid, &mut fields)?;
        next = fields.maybe_next();
        let Some(status) = next.filter(|field| !field.starts_with(b"\x01")) else {
            continue;
        };
        let status = status.strip_prefix(b"\n").unwrap_or(status);
        let change = status
            .first()
            .map(|letter| ChangeKind::from_letter(*letter))
            .transpose()?
            .flatten()
            .unwrap_or(ChangeKind::Modified);
        let original_path = matches!(change, ChangeKind::Renamed | ChangeKind::Copied)
            .then(|| fields.next().map(RepoPath::from_git))
            .transpose()?;
        let path = RepoPath::from_git(fields.next()?);
        entries.push(FileRevision {
            commit,
            path,
            original_path,
            change,
        });
        next = fields.maybe_next();
    }
    let has_more = entries.len() > skip + limit;
    entries.truncate(skip + limit);
    entries.drain(..skip.min(entries.len()));
    Ok(FileHistoryPage { entries, has_more })
}

/// The commit a history starts from. `None` for the default in a repository without commits.
async fn start(git: &Git, revision: Option<&Revision>) -> Result<Option<String>> {
    match revision {
        Some(revision) => repo::resolve(git, revision).await.map(Some),
        None => repo::try_resolve(git, &Revision::head()).await,
    }
}

/// The lines to follow.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(export)]
pub enum LineRange {
    /// From 1, both included.
    Lines { start: u32, end: u32 },
    /// The function whose first line matches this regular expression.
    Function { name: String },
}

/// A commit that changed the followed lines.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LineRevision {
    pub commit: Commit,
    pub path: RepoPath,
    pub original_path: Option<RepoPath>,
    /// Only the part about the followed lines.
    pub hunks: Vec<DiffHunk>,
}

/// The commits that changed some lines of a file, as `log -L` finds them. 200 at most by default.
pub async fn line_history(
    git: &Git,
    path: &RepoPath,
    range: &LineRange,
    revision: Option<&Revision>,
    limit: Option<u32>,
) -> Result<Vec<LineRevision>> {
    let Some(start) = start(git, revision).await? else {
        return Ok(Vec::new());
    };
    let mut option = OsString::from(match range {
        LineRange::Lines { start, end } => {
            if *start == 0 || end < start {
                return Err(GitError::invalid("invalid range of lines"));
            }
            format!("-L{start},{end}:")
        }
        LineRange::Function { name } => {
            let name = no_nul("the function name", name)?;
            if name.is_empty() || name.contains(':') {
                return Err(GitError::invalid(
                    "a function name cannot be empty or contain ':'",
                ));
            }
            format!("-L:{name}:")
        }
    });
    option.push(path.to_os_string()?);
    let output = commit_log(git)
        .args([
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--no-relative",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            "--find-renames",
        ])
        .arg(format!("--format=%x01{COMMIT_FORMAT}%x00"))
        .arg(format!("--max-count={}", limit.unwrap_or(DEFAULT_LIMIT)))
        .arg(option)
        .rev(start)
        .run()
        .await?;

    // Each commit starts a line with \x01, which no line of a patch does.
    let mut revisions = Vec::new();
    let mut rest = output.stdout.as_slice();
    while let Some(record) = rest.strip_prefix(b"\x01") {
        let end = record
            .windows(2)
            .position(|pair| pair == b"\n\x01")
            .map_or(record.len(), |position| position + 1);
        let (record, after) = record.split_at(end);
        rest = after;
        let mut parts = record.splitn(11, |byte| *byte == 0);
        let mut fields = Fields::new("the history of lines", parts.by_ref().take(10));
        let oid = fields.next()?;
        let commit = parse_commit(oid, &mut fields)?;
        let body = parts.next().unwrap_or_default();
        let body = body
            .windows(11)
            .position(|window| window == b"diff --git ")
            .map_or(&[][..], |position| &body[position..]);
        // Git separates the next commit with a NUL or an empty line.
        let mut end = body.len();
        while end > 0 && (body[end - 1] == 0 || body[..end].ends_with(b"\n\n")) {
            end -= 1;
        }
        let patches = patch::parse(&body[..end])?;
        let Some(first) = patches.first() else {
            continue;
        };
        let new_path = first.new_path.clone().or_else(|| first.old_path.clone());
        let Some(new_path) = new_path else {
            continue;
        };
        revisions.push(LineRevision {
            commit,
            original_path: first.old_path.clone().filter(|old| *old != new_path),
            path: new_path,
            hunks: patches
                .iter()
                .flat_map(|patch| &patch.hunks)
                .map(|hunk| text_hunk(hunk, true))
                .collect(),
        });
    }
    Ok(revisions)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum CommitSignatureStatus {
    Unsigned,
    Good,
    /// The signature matches, but nothing says the key belongs to the signer.
    GoodUntrusted,
    Bad,
    /// Good, but the signature has expired.
    ExpiredSignature,
    /// Good, made with a key that has expired since.
    ExpiredKey,
    /// Good, made with a revoked key.
    RevokedKey,
    /// Signed, but the key is missing or verification is not set up.
    CannotCheck,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CommitSignature {
    pub oid: String,
    pub status: CommitSignatureStatus,
    pub signer: Option<String>,
    pub key: Option<String>,
    pub fingerprint: Option<String>,
    /// `ultimate`, `fully`, `marginal`, `never` or `undefined`. Always `None` with git 2.40.
    pub trust: Option<String>,
    /// What the verification program printed, for details.
    pub output: String,
}

/// Verifies the signatures of commits, with the programs of the user's configuration
/// (`gpg.program`, `gpg.ssh.program`, `gpg.ssh.allowedSignersFile`).
pub async fn signatures(git: &Git, revisions: &[Revision]) -> Result<Vec<CommitSignature>> {
    let mut oids = Vec::with_capacity(revisions.len());
    for revision in revisions {
        oids.push(repo::resolve(git, revision).await?);
    }
    if oids.is_empty() {
        return Ok(Vec::new());
    }
    let trust = if git.supports(Feature::SignatureTrust) {
        "%GT"
    } else {
        ""
    };
    let output = git
        .read("log")
        .args(["-z", "--no-walk=unsorted"])
        .arg(format!(
            "--format=%H%x00%G?%x00%GS%x00%GK%x00%GF%x00{trust}%x00%GG"
        ))
        .revs(&oids)
        .paths([])
        .run()
        .await?;
    let mut fields = Fields::new("signatures", output.nul_fields());
    let mut signatures = Vec::new();
    let present = |field: &[u8]| (!field.is_empty()).then(|| text::lossy(field));
    while let Some(oid) = fields.maybe_next() {
        let oid = text::lossy(oid);
        let code = fields.next()?;
        let mut signature = CommitSignature {
            status: match code {
                b"G" => CommitSignatureStatus::Good,
                b"U" => CommitSignatureStatus::GoodUntrusted,
                b"B" => CommitSignatureStatus::Bad,
                b"X" => CommitSignatureStatus::ExpiredSignature,
                b"Y" => CommitSignatureStatus::ExpiredKey,
                b"R" => CommitSignatureStatus::RevokedKey,
                b"E" => CommitSignatureStatus::CannotCheck,
                _ => CommitSignatureStatus::Unsigned,
            },
            signer: present(fields.next()?),
            key: present(fields.next()?),
            fingerprint: present(fields.next()?),
            trust: present(fields.next()?),
            output: text::lossy(fields.next()?).trim_end().to_owned(),
            oid,
        };
        // Git says "none" too when it could not even try.
        if signature.status == CommitSignatureStatus::Unsigned
            && is_signed(git, &signature.oid).await?
        {
            signature.status = CommitSignatureStatus::CannotCheck;
        }
        signatures.push(signature);
    }
    Ok(signatures)
}

async fn is_signed(git: &Git, oid: &str) -> Result<bool> {
    let commit = git.read("cat-file").arg("commit").rev(oid).run().await?;
    Ok(commit
        .stdout
        .split(|byte| *byte == b'\n')
        .take_while(|line| !line.is_empty())
        .any(|line| line.starts_with(b"gpgsig")))
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct ShortlogOptions {
    /// HEAD, all branches and tags if empty.
    #[ts(as = "Option<_>", optional)]
    pub include: Vec<Revision>,
    #[ts(as = "Option<_>", optional)]
    pub exclude: Vec<Revision>,
    /// Counts committers rather than authors.
    #[ts(as = "Option<_>", optional)]
    pub committers: bool,
    pub since: Option<i64>,
    pub until: Option<i64>,
    /// `true` for merges only, `false` for no merges.
    pub merges: Option<bool>,
    #[ts(as = "Option<_>", optional)]
    pub paths: Vec<RepoPath>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AuthorStatistics {
    pub name: String,
    pub email: String,
    pub commits: u32,
}

/// Number of commits per person, the most active first, with `.mailmap` applied.
pub async fn shortlog(git: &Git, options: &ShortlogOptions) -> Result<Vec<AuthorStatistics>> {
    let mut revs = Vec::new();
    for revision in &options.include {
        revs.push(repo::resolve(git, revision).await?);
    }
    let all = revs.is_empty();
    if all && let Some(head) = repo::try_resolve(git, &Revision::head()).await? {
        revs.push(head);
    }
    for revision in &options.exclude {
        revs.push(format!("^{}", repo::resolve(git, revision).await?));
    }
    let mut cmd = git
        .read("shortlog")
        .args(["--summary", "--numbered", "--email"])
        .arg_if(options.committers, "--committer")
        .opt("--since=@", options.since)
        .opt("--until=@", options.until)
        .arg_if(options.merges == Some(true), "--merges")
        .arg_if(options.merges == Some(false), "--no-merges")
        .args(
            all.then_some(["--branches", "--tags", "--remotes"])
                .into_iter()
                .flatten(),
        );
    // Without any revision, shortlog would read a log from its standard input.
    if revs.is_empty() {
        return Ok(Vec::new());
    }
    cmd = cmd.revs(revs);
    cmd = if options.paths.is_empty() {
        cmd.paths([])
    } else {
        cmd.paths(&options.paths)
    };
    let output = cmd.run().await?;
    output
        .stdout
        .split(|byte| *byte == b'\n')
        .filter(|line| !line.is_empty())
        .map(|line| {
            // `   <count>\t<name> <<email>>`
            let unexpected = || GitError::parse("statistics", line.escape_ascii());
            let (count, person) = split_once(line, b'\t').ok_or_else(unexpected)?;
            let person = text::lossy(person);
            let (name, email) = person.rsplit_once(" <").ok_or_else(unexpected)?;
            Ok(AuthorStatistics {
                name: name.to_owned(),
                email: email.trim_end_matches('>').to_owned(),
                commits: text::lossy(count)
                    .trim()
                    .parse()
                    .map_err(|_| unexpected())?,
            })
        })
        .collect()
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct DescribeOptions {
    /// Lightweight tags too.
    #[ts(as = "Option<_>", optional)]
    pub lightweight: bool,
    /// Branches too.
    #[ts(as = "Option<_>", optional)]
    pub all_refs: bool,
    /// The number of commits and the id even on a tag.
    #[ts(as = "Option<_>", optional)]
    pub long: bool,
    #[ts(as = "Option<_>", optional)]
    pub first_parent: bool,
    /// The abbreviated id when no name applies.
    #[ts(as = "Option<_>", optional)]
    pub always: bool,
    /// Appends `-dirty` if the worktree has changes. Only without a revision.
    #[ts(as = "Option<_>", optional)]
    pub dirty: bool,
}

/// A name such as `v1.0-3-gabc1234`, from the nearest tag before a revision (HEAD by default).
/// `None` if no tag applies.
pub async fn describe(
    git: &Git,
    revision: Option<&Revision>,
    options: &DescribeOptions,
) -> Result<Option<String>> {
    if start(git, revision).await?.is_none() {
        return Ok(None);
    }
    // `--dirty` refreshes the index and saves it: give it a copy.
    let (git, _index) = if options.dirty && revision.is_none() {
        let (git, directory) = git.with_index_copy().await?;
        (git, Some(directory))
    } else {
        (git.clone(), None)
    };
    let describe = |always: bool| {
        let cmd = git
            .read("describe")
            .arg_if(options.lightweight, "--tags")
            .arg_if(options.all_refs, "--all")
            .arg_if(options.all_refs, "--exclude=jsi-git/*")
            .arg_if(options.long, "--long")
            .arg_if(options.first_parent, "--first-parent")
            .arg_if(always, "--always")
            .arg_if(options.dirty && revision.is_none(), "--dirty");
        match revision {
            Some(revision) => cmd.rev(revision.peeled()),
            None => cmd,
        }
    };
    match describe(options.always).run().await {
        Ok(output) => Ok(Some(output.text())),
        Err(error) if options.always || error.exit_code != Some(128) => Err(error),
        // The code is the same for all failures: if only the name was missing, the id will do.
        Err(_) => describe(true).run().await.map(|_| None),
    }
}

/// A name for a commit from the refs that contain it, such as `main~3`. `None` if none does.
pub async fn name_rev(git: &Git, revision: &Revision) -> Result<Option<String>> {
    let commit = repo::resolve(git, revision).await?;
    let output = git
        .read("name-rev")
        .args([
            "--name-only",
            "--refs=refs/heads/*",
            "--refs=refs/remotes/*",
            "--refs=refs/tags/*",
        ])
        .rev(commit)
        .run()
        .await?;
    Ok(Some(output.text()).filter(|name| name != "undefined"))
}

/// A commit of a branch, compared by content with another branch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CherryCommit {
    pub oid: String,
    pub subject: String,
    /// An equivalent change is already upstream.
    pub is_upstream: bool,
}

/// The commits of `head` that `upstream` lacks, oldest first, telling which ones have an
/// equivalent there. `limit` excludes the commits up to it.
pub async fn cherry(
    git: &Git,
    upstream: &Revision,
    head: &Revision,
    limit: Option<&Revision>,
) -> Result<Vec<CherryCommit>> {
    let mut revs = Vec::new();
    for revision in [Some(upstream), Some(head), limit].into_iter().flatten() {
        revs.push(repo::resolve(git, revision).await?);
    }
    let output = git
        .read("cherry")
        .args(["--verbose", "--abbrev=64"])
        .revs(revs)
        .run()
        .await?;
    output
        .stdout
        .split(|byte| *byte == b'\n')
        .filter(|line| !line.is_empty())
        .map(|line| {
            // `<+ or -> <id> <subject>`
            let mut parts = line.splitn(3, |byte| *byte == b' ');
            let (Some(sign), Some(oid)) = (parts.next(), parts.next()) else {
                return Err(GitError::parse("cherry", line.escape_ascii()));
            };
            Ok(CherryCommit {
                oid: text::lossy(oid),
                subject: parts.next().map(text::lossy).unwrap_or_default(),
                is_upstream: sign == b"-",
            })
        })
        .collect()
}
