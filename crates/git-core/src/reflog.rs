//! The journal of where refs have pointed, and the commits nothing points to any more.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, Result},
    parse::Fields,
    repo,
    runner::Git,
    text,
    validate::{BranchName, FullRefName, Revision},
    worktree,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ReflogEntry {
    /// 0 is the latest: `HEAD@{0}`.
    pub index: u32,
    /// Where the ref pointed after the change.
    pub oid: String,
    /// When it changed, in seconds since the Unix epoch.
    pub time: i64,
    /// Who changed it.
    pub name: String,
    pub email: String,
    /// Such as `commit`, `commit (amend)`, `checkout`, `reset`.
    pub action: String,
    pub message: String,
    /// Subject of the commit.
    pub subject: String,
}

fn name_of(reference: Option<&FullRefName>) -> &str {
    reference.map_or("HEAD", FullRefName::as_str)
}

async fn has_log(git: &Git, name: &str) -> Result<bool> {
    let output = git
        .read("reflog")
        .args(["exists", name])
        .ok_codes(&[0, 1])
        .run()
        .await?;
    Ok(output.success())
}

/// The changes of a ref (HEAD if not given), latest first. Empty if it has no journal.
pub async fn entries(
    git: &Git,
    reference: Option<&FullRefName>,
    skip: u32,
    limit: u32,
) -> Result<Vec<ReflogEntry>> {
    let name = name_of(reference);
    if !has_log(git, name).await?
        || repo::try_resolve(git, &Revision::new(name)?)
            .await?
            .is_none()
    {
        return Ok(Vec::new());
    }
    let output = git
        .read("log")
        .args([
            "--walk-reflogs",
            "-z",
            "--date=unix",
            "--format=%H%x00%gd%x00%gn%x00%ge%x00%gs%x00%s",
        ])
        .arg(format!("--max-count={limit}"))
        .arg(format!("--skip={skip}"))
        .rev(name)
        .paths([])
        .run()
        .await?;
    let mut fields = Fields::new("the reflog", output.nul_fields());
    let mut entries = Vec::new();
    let mut index = skip;
    while let Some(oid) = fields.maybe_next() {
        // `<ref>@{<seconds>}`
        let selector = text::lossy(fields.next()?);
        let time = selector
            .rsplit_once("@{")
            .and_then(|(_, time)| time.trim_end_matches('}').parse().ok())
            .ok_or_else(|| GitError::parse("the reflog", &selector))?;
        let name = text::lossy(fields.next()?);
        let email = text::lossy(fields.next()?);
        let said = text::lossy(fields.next()?);
        let (action, message) = said.split_once(": ").unwrap_or((&said, ""));
        entries.push(ReflogEntry {
            index,
            oid: text::lossy(oid),
            time,
            name,
            email,
            action: action.to_owned(),
            message: message.to_owned(),
            subject: text::lossy(fields.next()?),
        });
        index += 1;
    }
    Ok(entries)
}

/// A commit that no branch, tag or other ref leads to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LostCommit {
    pub oid: String,
    pub parents: Vec<String>,
    pub author_name: String,
    /// Commit date, in seconds since the Unix epoch.
    pub time: i64,
    pub subject: String,
    /// No other lost commit descends from it: restoring it brings back its whole line.
    pub is_tip: bool,
    /// Still recorded in a reflog, so git keeps it until that entry expires.
    pub in_reflog: bool,
}

/// The commits that neither a ref nor the HEAD of a worktree leads to, latest first: those of
/// deleted branches, amended and rebased commits, dropped stashes. Restore points of the
/// application do not count as references, and their own commits are not listed.
///
/// Looks at every object of the repository: long on a large one, so give a cancellable handle.
pub async fn lost_commits(git: &Git, limit: u32) -> Result<Vec<LostCommit>> {
    let objects = git
        .read("cat-file")
        .args([
            "--batch-all-objects",
            "--unordered",
            "--batch-check=%(objecttype) %(objectname)",
        ])
        .run()
        .await?;
    let mut input = String::new();
    for line in text::lossy(&objects.stdout).lines() {
        if let Some(oid) = line.strip_prefix("commit ") {
            input.push_str(oid);
            input.push('\n');
        }
    }
    if input.is_empty() {
        return Ok(Vec::new());
    }

    let refs = git
        .read("for-each-ref")
        .arg("--format=%(refname) %(objecttype) %(objectname) %(*objecttype) %(*objectname)")
        .run()
        .await?;
    let mut exclude = Vec::new();
    for line in text::lossy(&refs.stdout).lines() {
        let words: Vec<&str> = line.split(' ').collect();
        if words[0].starts_with("refs/jsi-git/") {
            continue;
        }
        match words[1..] {
            ["commit", oid, ..] | [_, _, "commit" | "tag", oid] => exclude.push(oid.to_owned()),
            _ => {}
        }
    }
    exclude.extend(
        worktree::list(git)
            .await?
            .into_iter()
            .filter_map(|w| w.head),
    );
    for oid in exclude {
        input.push('^');
        input.push_str(&oid);
        input.push('\n');
    }

    let logged = git
        .read("rev-list")
        .args(["--no-walk", "--reflog"])
        .run()
        .await?
        .text();
    let logged: HashSet<&str> = logged.lines().collect();

    let output = git
        .read("log")
        .args([
            "-z",
            "--date-order",
            "--format=%H%x00%P%x00%aN%x00%ct%x00%s%x00%ce",
        ])
        .arg("--stdin")
        .stdin(input)
        .run()
        .await?;
    let mut fields = Fields::new("lost commits", output.nul_fields());
    let mut commits = Vec::new();
    while let Some(oid) = fields.maybe_next() {
        let oid = text::lossy(oid);
        let commit = LostCommit {
            in_reflog: logged.contains(oid.as_str()),
            oid,
            parents: fields
                .next_str()?
                .split_whitespace()
                .map(str::to_owned)
                .collect(),
            author_name: text::lossy(fields.next()?),
            time: fields.next_str()?.parse().unwrap_or(0),
            subject: text::lossy(fields.next()?),
            is_tip: false,
        };
        // Restore points, those already deleted included, and the commit of rebase planning.
        let committer = fields.next()?;
        if !matches!(committer, b"jsi-git@localhost" | b"jsi-git") && commits.len() < limit as usize
        {
            commits.push(commit);
        }
    }
    let parents: HashSet<String> = commits.iter().flat_map(|c| c.parents.clone()).collect();
    for commit in &mut commits {
        commit.is_tip = !parents.contains(&commit.oid);
    }
    Ok(commits)
}

/// Creates a branch on a commit found in a reflog or among the lost ones, without switching to it.
pub async fn recover(git: &Git, commit: &Revision, branch: &BranchName) -> Result<()> {
    let oid = repo::resolve(git, commit).await?;
    git.write("branch")
        .arg("--no-track")
        .rev(branch)
        .rev(oid)
        .run()
        .await?;
    Ok(())
}

/// Which entries to remove.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(export)]
pub enum ReflogExpiry {
    All,
    Never,
    OlderThanDays { days: u32 },
}

impl ReflogExpiry {
    fn value(self) -> String {
        match self {
            Self::All => "all".to_owned(),
            Self::Never => "never".to_owned(),
            Self::OlderThanDays { days } => format!("{days}.days.ago"),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct ExpireOptions {
    /// HEAD and all branches, local and remote, if not given.
    pub reference: Option<FullRefName>,
    /// The configured delay (`gc.reflogExpire`) if not given.
    pub expire: Option<ReflogExpiry>,
    /// The same for entries no longer reachable from the ref.
    pub expire_unreachable: Option<ReflogExpiry>,
    /// Also removes entries whose commits are missing.
    #[ts(as = "Option<_>", optional)]
    pub stale_fix: bool,
}

/// Removes old entries of reflogs, after which `gc` can delete the commits they kept.
///
/// **Destructive**, and restore points do not record reflogs: what is removed is gone. The stash,
/// which lives in a reflog, is only touched if named.
pub async fn expire(git: &Git, options: &ExpireOptions) -> Result<()> {
    let refs = match &options.reference {
        Some(reference) => vec![reference.as_str().to_owned()],
        None => {
            let listed = git
                .read("for-each-ref")
                .args(["--format=%(refname)", "refs/heads", "refs/remotes"])
                .run()
                .await?;
            let mut refs = vec!["HEAD".to_owned()];
            for name in text::lossy(&listed.stdout).lines() {
                if has_log(git, name).await? {
                    refs.push(name.to_owned());
                }
            }
            if !has_log(git, "HEAD").await? {
                refs.remove(0);
            }
            refs
        }
    };
    // Command lines are limited in length.
    for batch in refs.chunks(100) {
        git.write("reflog")
            .arg("expire")
            .opt("--expire=", options.expire.map(ReflogExpiry::value))
            .opt(
                "--expire-unreachable=",
                options.expire_unreachable.map(ReflogExpiry::value),
            )
            .arg_if(options.stale_fix, "--stale-fix")
            .revs(batch)
            .run()
            .await?;
    }
    Ok(())
}

/// Removes one entry, `<ref>@{index}`. **Destructive**, like [`expire`]. The stash is refused:
/// dropping one of its entries is an operation of its own.
pub async fn delete_entry(git: &Git, reference: Option<&FullRefName>, index: u32) -> Result<()> {
    let name = name_of(reference);
    if name == "refs/stash" {
        return Err(GitError::invalid("use the stash to drop a stash"));
    }
    git.write("reflog")
        .arg("delete")
        .rev(format!("{name}@{{{index}}}"))
        .run()
        .await?;
    Ok(())
}
