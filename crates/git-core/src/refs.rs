//! Branches, tags and remotes. Restore points (`refs/jsi-git/`) are never listed.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, Result},
    parse::{Fields, split_once},
    runner::{Git, Output},
    text,
    validate::Revision,
};

/// The branch a local branch follows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Upstream {
    /// Such as `origin/main`.
    pub name: String,
    /// Such as `refs/remotes/origin/main`.
    pub full_name: String,
    /// `None` if the upstream is another local branch.
    pub remote: Option<String>,
    /// Whether it is configured but does not exist, usually because it was deleted.
    pub gone: bool,
    pub ahead: u32,
    pub behind: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LocalBranch {
    pub name: String,
    /// Such as `refs/heads/main`.
    pub full_name: String,
    pub is_head: bool,
    pub upstream: Option<Upstream>,
    /// The worktree where the branch is checked out, including the current one.
    pub worktree: Option<String>,
    pub tip: BranchTip,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RemoteBranch {
    /// Such as `main`, without the remote.
    pub name: String,
    /// Such as `refs/remotes/origin/main`.
    pub full_name: String,
    /// Name of the remote. Can be one that is not configured any more.
    pub remote: String,
    /// Whether this is the default branch of the remote.
    pub is_default: bool,
    pub tip: BranchTip,
}

/// The last commit of a branch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BranchTip {
    pub oid: String,
    pub subject: String,
    pub author_name: String,
    /// Commit date, in seconds since the Unix epoch.
    pub time: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Tag {
    pub name: String,
    /// Such as `refs/tags/v1.0`.
    pub full_name: String,
    /// The tagged object, usually a commit.
    pub target: String,
    /// `None` for a lightweight tag.
    pub annotation: Option<TagAnnotation>,
    /// First line of the annotation, or of the commit message for a lightweight tag.
    pub subject: String,
    /// Date of the annotation or of the commit, in seconds since the Unix epoch.
    pub time: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TagAnnotation {
    /// Id of the tag object.
    pub oid: String,
    pub tagger_name: String,
    pub is_signed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Remote {
    pub name: String,
    /// Git fetches from the first one. It pushes to all if there is no push URL.
    pub urls: Vec<String>,
    pub push_urls: Vec<String>,
    pub fetch_refspecs: Vec<String>,
}

/// Local branches, by name.
pub async fn local_branches(git: &Git) -> Result<Vec<LocalBranch>> {
    const FORMAT: &str = "%(refname)%00%(HEAD)%00%(worktreepath)%00%(upstream)%00%(upstream:short)\
        %00%(upstream:remotename)%00%(upstream:track,nobracket)%00%(objectname)%00\
        %(contents:subject)%00%(authorname)%00%(committerdate:unix)%00";
    let output = for_each_ref(git, FORMAT, &["refs/heads"]).await?;
    parse_records(&output, |full_name, fields| {
        let full_name = text::escape(full_name);
        Ok(LocalBranch {
            name: short_name(&full_name, "refs/heads/"),
            full_name,
            is_head: fields.next()? == b"*",
            worktree: optional(fields.next()?),
            upstream: parse_upstream(fields)?,
            tip: parse_tip(fields)?,
        })
    })
}

/// Remote-tracking branches, by remote and name.
pub async fn remote_branches(git: &Git) -> Result<Vec<RemoteBranch>> {
    const FORMAT: &str = "%(refname)%00%(symref)%00%(objectname)%00%(contents:subject)%00\
        %(authorname)%00%(committerdate:unix)%00";
    let (output, remotes) =
        tokio::try_join!(for_each_ref(git, FORMAT, &["refs/remotes"]), remotes(git))?;

    let mut defaults = Vec::new();
    let mut branches = parse_records(&output, |full_name, fields| {
        let full_name = text::escape(full_name);
        let short = short_name(&full_name, "refs/remotes/");
        // Names of remotes can contain slashes, so prefer the longest that matches.
        let (remote, name) = remotes
            .iter()
            .filter_map(|remote| {
                let name = short.strip_prefix(&remote.name)?.strip_prefix('/')?;
                Some((remote.name.as_str(), name))
            })
            .max_by_key(|(remote, _)| remote.len())
            .or_else(|| short.split_once('/'))
            .unwrap_or(("", &short));
        let symbolic = fields.next()?;
        if !symbolic.is_empty() {
            defaults.push(text::escape(symbolic));
        }
        Ok(RemoteBranch {
            name: name.to_owned(),
            remote: remote.to_owned(),
            is_default: false,
            tip: parse_tip(fields)?,
            full_name,
        })
    })?;
    // `refs/remotes/origin/HEAD` only tells which branch is the default one.
    branches.retain(|branch| branch.name != "HEAD");
    for branch in &mut branches {
        branch.is_default = defaults.contains(&branch.full_name);
    }
    Ok(branches)
}

/// Tags, the most recent first.
pub async fn tags(git: &Git) -> Result<Vec<Tag>> {
    const FORMAT: &str = "%(refname)%00%(objecttype)%00%(objectname)%00%(*objectname)%00\
        %(taggername)%00%(contents:signature)%00%(contents:subject)%00%(creatordate:unix)%00";
    let output = git
        .read("for-each-ref")
        .args([
            "--sort=-creatordate",
            &format!("--format={FORMAT}"),
            "refs/tags",
        ])
        .run()
        .await?;
    parse_records(&output, |full_name, fields| {
        let full_name = text::escape(full_name);
        let is_annotated = fields.next()? == b"tag";
        let oid = fields.next_string()?;
        let target = fields.next_string()?;
        let tagger_name = text::lossy(fields.next()?);
        let is_signed = !fields.next()?.is_empty();
        Ok(Tag {
            name: short_name(&full_name, "refs/tags/"),
            full_name,
            target: if is_annotated { target } else { oid.clone() },
            annotation: is_annotated.then_some(TagAnnotation {
                oid,
                tagger_name,
                is_signed,
            }),
            subject: text::lossy(fields.next()?),
            time: fields.next_str()?.parse().ok(),
        })
    })
}

/// Configured remotes, by name.
pub async fn remotes(git: &Git) -> Result<Vec<Remote>> {
    let output = git
        .read("config")
        .args([
            "--null",
            "--get-regexp",
            r"^remote\..*\.(url|pushurl|fetch)$",
        ])
        .ok_codes(&[0, 1]) // 1: no match
        .run()
        .await?;
    let mut remotes = BTreeMap::new();
    for entry in output.nul_fields() {
        // `remote.<name>.<variable>\n<value>`, or no value at all for a lone key.
        let Some((key, value)) = split_once(entry, b'\n') else {
            continue;
        };
        let key = text::escape(key);
        let value = text::lossy(value);
        let Some((name, variable)) = key
            .strip_prefix("remote.")
            .and_then(|key| key.rsplit_once('.'))
        else {
            continue;
        };
        let remote = remotes.entry(name.to_owned()).or_insert_with(|| Remote {
            name: name.to_owned(),
            urls: Vec::new(),
            push_urls: Vec::new(),
            fetch_refspecs: Vec::new(),
        });
        match variable {
            "url" => remote.urls.push(value),
            "pushurl" => remote.push_urls.push(value),
            _ => remote.fetch_refspecs.push(value),
        }
    }
    Ok(remotes.into_values().collect())
}

/// Full names of the local branches whose commits are all reachable from `into`.
pub async fn merged_branches(git: &Git, into: &Revision) -> Result<Vec<String>> {
    let output = git
        .read("for-each-ref")
        .args([
            format!("--merged={}", into.peeled()).as_str(),
            "--format=%(refname)%00",
            "refs/heads",
        ])
        .run()
        .await?;
    parse_records(&output, |name, _| Ok(text::escape(name)))
}

async fn for_each_ref(git: &Git, format: &str, patterns: &[&str]) -> Result<Output> {
    git.read("for-each-ref")
        .arg(format!("--format={format}"))
        .args(patterns)
        .run()
        .await
}

/// Parses an output of `for-each-ref` whose format ends each field with `%00`. `parse` receives the
/// first field, then reads the others.
pub(crate) fn parse_records<'a, T>(
    output: &'a Output,
    mut parse: impl FnMut(&'a [u8], &mut Fields<'a, &mut dyn Iterator<Item = &'a [u8]>>) -> Result<T>,
) -> Result<Vec<T>> {
    let mut records = Vec::new();
    let mut fields = output.nul_fields();
    let fields: &mut dyn Iterator<Item = &'a [u8]> = &mut fields;
    let mut fields = Fields::new("the refs", fields);
    while let Some(first) = fields.maybe_next() {
        // Git ends each record with a line break, which lands in the next one.
        let first = first.strip_prefix(b"\n").unwrap_or(first);
        if first.is_empty() {
            break;
        }
        records.push(parse(first, &mut fields)?);
    }
    Ok(records)
}

type RefFields<'a, 'b> = Fields<'a, &'b mut dyn Iterator<Item = &'a [u8]>>;

fn parse_upstream(fields: &mut RefFields<'_, '_>) -> Result<Option<Upstream>> {
    let full_name = text::escape(fields.next()?);
    let name = text::escape(fields.next()?);
    let remote = optional(fields.next()?);
    let track = fields.next_str()?;
    if full_name.is_empty() {
        return Ok(None);
    }
    // `gone`, `ahead 1`, `behind 2`, `ahead 1, behind 2`, or nothing when both are equal.
    let count = |word: &str| -> Result<u32> {
        track
            .split(", ")
            .find_map(|part| part.strip_prefix(word)?.strip_prefix(' '))
            .map_or(Ok(0), |count| {
                count
                    .parse()
                    .map_err(|_| GitError::parse("the upstream", track))
            })
    };
    Ok(Some(Upstream {
        name,
        full_name,
        // A local upstream is configured with the remote `.`.
        remote: remote.filter(|remote| remote != "."),
        gone: track == "gone",
        ahead: count("ahead")?,
        behind: count("behind")?,
    }))
}

fn parse_tip(fields: &mut RefFields<'_, '_>) -> Result<BranchTip> {
    Ok(BranchTip {
        oid: fields.next_string()?,
        subject: text::lossy(fields.next()?),
        author_name: text::lossy(fields.next()?),
        time: fields.next_str()?.parse().unwrap_or(0),
    })
}

fn short_name(full_name: &str, prefix: &str) -> String {
    full_name
        .strip_prefix(prefix)
        .unwrap_or(full_name)
        .to_owned()
}

fn optional(field: &[u8]) -> Option<String> {
    (!field.is_empty()).then(|| text::escape(field))
}
