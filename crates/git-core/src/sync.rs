//! Exchanging commits with other repositories: fetch, pull, push and `ls-remote`.
//!
//! **Destructive**: [`fetch`] with `prune` or `force`, [`pull`], which changes the current branch,
//! and [`push`] and [`push_mirror`] when they force or delete. The caller takes a restore point
//! first for what is local; what a push overwrites on the server cannot be restored from here.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, GitErrorKind, Result},
    file_ops::unmerged_paths,
    outcome::AutostashWatch,
    parse::split_once,
    path::RepoPath,
    refs,
    remote::{EXCLUDE_JSI, Refspec, excluding_restore_points},
    repo::{self, OperationKind},
    runner::Git,
    text,
    validate::{BranchName, FullRefName, RemoteName, RemoteUrl, Revision, checked_string, no_nul},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum RecurseSubmodules {
    Yes,
    OnDemand,
    /// Only for push: fails if a submodule commit is not pushed.
    Check,
    No,
}

impl RecurseSubmodules {
    fn value(self) -> &'static str {
        match self {
            Self::Yes => "yes",
            Self::OnDemand => "on-demand",
            Self::Check => "check",
            Self::No => "no",
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct FetchOptions {
    /// All remotes if not given.
    pub remote: Option<RemoteName>,
    /// What to fetch, instead of the configured refspecs. Needs a remote.
    #[ts(as = "Option<_>", optional)]
    pub refspecs: Vec<Refspec>,
    /// Deletes the tracking branches that are gone. The configuration decides if not given.
    pub prune: Option<bool>,
    pub prune_tags: Option<bool>,
    /// All tags, or none. Those of the fetched commits if not given.
    pub tags: Option<bool>,
    pub depth: Option<u32>,
    /// More commits below a shallow history.
    pub deepen: Option<u32>,
    pub shallow_since: Option<String>,
    #[ts(as = "Option<_>", optional)]
    pub unshallow: bool,
    /// Lets refspecs overwrite refs that do not fast-forward.
    #[ts(as = "Option<_>", optional)]
    pub force: bool,
    /// Updates all refs or none.
    #[ts(as = "Option<_>", optional)]
    pub atomic: bool,
    /// Downloads everything again, as after changing the partial clone filter.
    #[ts(as = "Option<_>", optional)]
    pub refetch: bool,
    /// Makes the fetched branch the upstream of the current one.
    #[ts(as = "Option<_>", optional)]
    pub set_upstream: bool,
    pub recurse_submodules: Option<RecurseSubmodules>,
    pub jobs: Option<u32>,
}

/// A ref that a fetch changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FetchedRef {
    /// Such as `refs/remotes/origin/main`.
    pub name: String,
    /// `None` for a new ref.
    pub old_oid: Option<String>,
    /// `None` for a deleted one.
    pub new_oid: Option<String>,
}

/// Downloads from one remote or all of them, and returns the refs that changed.
pub async fn fetch(git: &Git, options: &FetchOptions) -> Result<Vec<FetchedRef>> {
    let shallow_since = match &options.shallow_since {
        Some(date) => Some(no_nul("the date", date)?),
        None => None,
    };
    if options.remote.is_none() && (!options.refspecs.is_empty() || options.set_upstream) {
        return Err(GitError::invalid("choose the remote to fetch from"));
    }
    // Explicit refspecs replace the configured ones, so nothing is to be excluded from them.
    let fetching = if options.refspecs.is_empty() {
        excluding_restore_points(git).await?
    } else {
        git.clone()
    };
    let mut command = fetching
        .write("fetch")
        .progress()
        .opt("--depth=", options.depth)
        .opt("--deepen=", options.deepen)
        .opt("--shallow-since=", shallow_since)
        .arg_if(options.unshallow, "--unshallow")
        .arg_if(options.force, "--force")
        .arg_if(options.atomic, "--atomic")
        .arg_if(options.refetch, "--refetch")
        .arg_if(options.set_upstream, "--set-upstream")
        .opt(
            "--recurse-submodules=",
            options.recurse_submodules.map(RecurseSubmodules::value),
        )
        .opt("--jobs=", options.jobs)
        .arg_if(options.tags == Some(true), "--tags")
        .arg_if(options.tags == Some(false), "--no-tags");
    for (value, on, off) in [
        (options.prune, "--prune", "--no-prune"),
        (options.prune_tags, "--prune-tags", "--no-prune-tags"),
    ] {
        if let Some(value) = value {
            command = command.arg(if value { on } else { off });
        }
    }
    let command = match &options.remote {
        Some(remote) => command.rev(remote).revs(&options.refspecs),
        None => command.arg("--all"),
    };
    let before = all_refs(git).await?;
    command.run().await?;
    let mut after = all_refs(git).await?;
    let mut changed = Vec::new();
    for (name, old) in before {
        let new = after.remove(&name);
        if new.as_ref() != Some(&old) {
            changed.push(FetchedRef {
                name,
                old_oid: Some(old),
                new_oid: new,
            });
        }
    }
    changed.extend(after.into_iter().map(|(name, new)| FetchedRef {
        name,
        old_oid: None,
        new_oid: Some(new),
    }));
    changed.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(changed)
}

/// The two commits between which a pull request changes files.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PullRequestRange {
    /// Where the branch of the pull request left its target.
    pub base: String,
    pub head: String,
}

/// What a hosting platform says about a pull request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PullRequestSource {
    /// Ref of the server which holds the head, such as `refs/pull/12/head`.
    pub head_ref: FullRefName,
    pub head: Revision,
    /// A commit of the target branch, or the merge base itself.
    pub base: Revision,
    pub target_branch: BranchName,
}

/// Downloads the commits of a pull request that are missing here, and returns those to compare.
/// Changes no ref: git keeps such commits for two weeks, then they are downloaded again.
pub async fn fetch_pull_request(
    git: &Git,
    remote: &RemoteName,
    source: &PullRequestSource,
) -> Result<PullRequestRange> {
    let target = source.target_branch.full_ref();
    let head = source.head_ref.as_str();
    // The target branch can be deleted since. Some servers also give a commit by its id.
    let attempts: [&[&str]; 3] = [&[head, &target], &[head], &[head, source.base.as_str()]];
    for wanted in attempts {
        if let Some(range) = pull_request_range(git, source).await? {
            return Ok(range);
        }
        let fetched = git
            .write("fetch")
            .progress()
            .args(["--no-tags", "--no-write-fetch-head", "--refmap="])
            .rev(remote)
            .revs(wanted)
            .run()
            .await;
        match fetched {
            Ok(_) => {}
            Err(error) if error.kind == GitErrorKind::RevisionNotFound => {}
            // Servers refuse an id in their own ways.
            Err(_) if wanted.contains(&source.base.as_str()) => {}
            Err(error) => return Err(error),
        }
    }
    if let Some(range) = pull_request_range(git, source).await? {
        return Ok(range);
    }
    Err(GitError::new(
        GitErrorKind::RevisionNotFound,
        "the server does not have these commits any more: the pull request changed",
    ))
}

/// `None` if a commit is missing.
async fn pull_request_range(
    git: &Git,
    source: &PullRequestSource,
) -> Result<Option<PullRequestRange>> {
    let (Some(base), Some(head)) = (
        repo::try_resolve(git, &source.base).await?,
        repo::try_resolve(git, &source.head).await?,
    ) else {
        return Ok(None);
    };
    let merge_base = git
        .read("merge-base")
        .rev(&base)
        .rev(&head)
        .ok_codes(&[0, 1]) // 1: unrelated
        .run()
        .await?
        .text();
    let base = match merge_base.trim() {
        "" => base,
        merge_base => merge_base.to_owned(),
    };
    Ok(Some(PullRequestRange { base, head }))
}

/// The address git really uses for a remote, after the `url.<base>.insteadOf` settings.
pub async fn effective_url(git: &Git, remote: &RemoteName) -> Result<String> {
    let output = git
        .read("ls-remote")
        .arg("--get-url")
        .rev(remote)
        .run()
        .await?;
    Ok(output.text().trim_end_matches(['\r', '\n']).to_owned())
}

async fn all_refs(git: &Git) -> Result<BTreeMap<String, String>> {
    let output = git
        .read("for-each-ref")
        .arg("--format=%(refname)%00%(symref)%00%(objectname)%00")
        .run()
        .await?;
    let entries = refs::parse_records(&output, |name, fields| {
        let is_symbolic = !fields.next()?.is_empty();
        Ok((text::escape(name), is_symbolic, fields.next_string()?))
    })?;
    // `origin/HEAD` only follows another ref.
    Ok(entries
        .into_iter()
        .filter(|(name, is_symbolic, _)| !is_symbolic && !name.starts_with("refs/jsi-git/"))
        .map(|(name, _, oid)| (name, oid))
        .collect())
}

/// How to integrate what was fetched.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum PullMode {
    /// Fast-forwards when possible, merges otherwise.
    Merge,
    /// Always records a merge commit.
    MergeCommit,
    FastForwardOnly,
    Rebase,
    /// Rebases and keeps the merge commits.
    RebaseMerges,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct PullOptions {
    /// The upstream if not given.
    pub remote: Option<RemoteName>,
    /// The branch on the remote. Needs a remote.
    pub branch: Option<BranchName>,
    /// The configuration decides if not given, and git refuses divergent branches without one.
    pub mode: Option<PullMode>,
    /// Stashes local changes around the operation.
    pub autostash: Option<bool>,
    pub prune: Option<bool>,
    pub tags: Option<bool>,
    pub recurse_submodules: Option<RecurseSubmodules>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum PullOutcome {
    UpToDate,
    FastForwarded,
    Merged,
    Rebased,
    /// The merge or rebase stopped and waits: see [`crate::repo::operations`].
    Conflicts {
        operation: OperationKind,
        files: Vec<RepoPath>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PullResult {
    pub outcome: PullOutcome,
    /// `None` if there was no commit.
    pub old_oid: Option<String>,
    pub new_oid: Option<String>,
    /// Files whose stashed changes could not be put back, usually because of a conflict. They are
    /// still in the stash.
    pub autostash_conflicts: Vec<RepoPath>,
}

/// **Destructive**: it changes the current branch and the worktree.
pub async fn pull(git: &Git, options: &PullOptions) -> Result<PullResult> {
    if options.remote.is_none() && options.branch.is_some() {
        return Err(GitError::invalid("choose the remote of the branch"));
    }
    let mut command = excluding_restore_points(git)
        .await?
        .write("pull")
        .progress()
        .arg("--no-edit");
    if let Some(mode) = options.mode {
        command = command.args(match mode {
            PullMode::Merge => &["--no-rebase", "--ff"][..],
            PullMode::MergeCommit => &["--no-rebase", "--no-ff"],
            PullMode::FastForwardOnly => &["--no-rebase", "--ff-only"],
            PullMode::Rebase => &["--rebase=true"],
            PullMode::RebaseMerges => &["--rebase=merges"],
        });
    }
    for (value, on, off) in [
        (options.autostash, "--autostash", "--no-autostash"),
        (options.prune, "--prune", "--no-prune"),
        (options.tags, "--tags", "--no-tags"),
    ] {
        if let Some(value) = value {
            command = command.arg(if value { on } else { off });
        }
    }
    command = command.opt(
        "--recurse-submodules=",
        options.recurse_submodules.map(RecurseSubmodules::value),
    );
    if let Some(remote) = &options.remote {
        command = command.rev(remote);
        // Full name: a tag of the same name would win otherwise.
        command = command.revs(options.branch.as_ref().map(BranchName::full_ref));
    }

    let head = Revision::head();
    let old_oid = repo::try_resolve(git, &head).await?;
    let was_busy = !repo::operations(git).await?.is_empty();
    let autostash = AutostashWatch::new(git).await?;
    let result = command.run().await;
    let new_oid = repo::try_resolve(git, &head).await?;
    let kept = autostash.kept(git).await?;
    let files = match &result {
        Ok(_) => Vec::new(),
        Err(_) => unmerged_paths(git).await?,
    };
    let (outcome, autostash_conflicts) = match result {
        Ok(_) => {
            let outcome = integration(git, old_oid.as_deref(), new_oid.as_deref()).await?;
            (outcome, not_put_back(git, kept.as_deref()).await?)
        }
        Err(error) => {
            let operation = repo::operations(git)
                .await?
                .into_iter()
                .map(|operation| operation.kind)
                .find(|kind| matches!(kind, OperationKind::Merge | OperationKind::Rebase));
            match operation {
                // A merge stopped without conflict is a failure, such as a hook refusing.
                Some(operation)
                    if !was_busy && (operation == OperationKind::Rebase || !files.is_empty()) =>
                {
                    (PullOutcome::Conflicts { operation, files }, Vec::new())
                }
                // Since git 2.98, failing to put the stashed changes back is a failure.
                None if !was_busy && kept.is_some() && new_oid != old_oid => {
                    let outcome = integration(git, old_oid.as_deref(), new_oid.as_deref()).await?;
                    (outcome, not_put_back(git, kept.as_deref()).await?)
                }
                _ => return Err(error),
            }
        }
    };
    Ok(PullResult {
        outcome,
        old_oid,
        new_oid,
        autostash_conflicts,
    })
}

/// The files in conflict because of the changes that were set aside, or else all the files of the
/// stash that still holds them.
async fn not_put_back(git: &Git, stash: Option<&str>) -> Result<Vec<RepoPath>> {
    let conflicts = unmerged_paths(git).await?;
    let Some(stash) = stash.filter(|_| conflicts.is_empty()) else {
        return Ok(conflicts);
    };
    let output = git
        .read("diff-tree")
        .args(["-r", "--name-only", "--no-renames", "-z"])
        .revs([&format!("{stash}^1"), stash])
        .run()
        .await?;
    Ok(output.nul_fields().map(RepoPath::from_git).collect())
}

async fn integration(git: &Git, old: Option<&str>, new: Option<&str>) -> Result<PullOutcome> {
    let (old, new) = match (old, new) {
        (old, new) if old == new => return Ok(PullOutcome::UpToDate),
        (Some(old), Some(new)) => (old, new),
        _ => return Ok(PullOutcome::FastForwarded),
    };
    let ancestor = git
        .read("merge-base")
        .arg("--is-ancestor")
        .rev(old)
        .rev(new)
        .ok_codes(&[0, 1])
        .run()
        .await?;
    if !ancestor.success() {
        return Ok(PullOutcome::Rebased);
    }
    // A merge commit made here has the previous commit as its first parent.
    let parents = git
        .read("rev-list")
        .args(["--parents", "--max-count=1"])
        .rev(new)
        .run()
        .await?
        .text();
    let mut parents = parents.split(' ').skip(1);
    Ok(if parents.next() == Some(old) && parents.next().is_some() {
        PullOutcome::Merged
    } else {
        PullOutcome::FastForwarded
    })
}

checked_string!(
    /// The full id of an object, as expected on a server. Empty means that the ref must not exist.
    ExpectedOid,
    "object id",
    |oid| {
        if oid.is_empty()
            || matches!(oid.len(), 40 | 64) && oid.bytes().all(|b| b.is_ascii_hexdigit())
        {
            Ok(())
        } else {
            Err("a full object id is expected")
        }
    }
);

/// Whether a ref of the server may lose commits.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum PushForce {
    #[default]
    No,
    /// Only if the server still has this commit, usually the one of the tracking branch when the
    /// user decided. A fetch in the meantime does not change what is expected.
    WithLease {
        expected: ExpectedOid,
    },
    Yes,
}

/// One ref to update on the server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PushRef {
    /// What to send. `None` deletes the destination.
    pub source: Option<Revision>,
    /// Such as `refs/heads/main`.
    pub destination: FullRefName,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub force: PushForce,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum PushTags {
    /// The configuration decides whether to follow tags.
    #[default]
    Configured,
    /// Only the listed refs.
    None,
    /// Also the annotated tags of the commits sent.
    Follow,
    All,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct PushOptions {
    #[ts(as = "Option<_>", optional)]
    pub tags: PushTags,
    #[ts(as = "Option<_>", optional)]
    pub all_branches: bool,
    /// Makes the destinations the upstreams of the local branches sent.
    #[ts(as = "Option<_>", optional)]
    pub set_upstream: bool,
    /// Updates all refs or none.
    #[ts(as = "Option<_>", optional)]
    pub atomic: bool,
    #[ts(as = "Option<_>", optional)]
    pub dry_run: bool,
    /// Skips the `pre-push` hook.
    #[ts(as = "Option<_>", optional)]
    pub no_verify: bool,
    /// Strings for the server, such as `ci.skip`.
    #[ts(as = "Option<_>", optional)]
    pub push_options: Vec<String>,
    pub recurse_submodules: Option<RecurseSubmodules>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum PushStatus {
    Created,
    FastForwarded,
    Forced,
    Deleted,
    UpToDate,
    /// The server has commits that would be lost.
    NonFastForward,
    /// The server does not have the expected commit.
    LeaseRejected,
    /// A tag of this name exists.
    AlreadyExists,
    /// Refused by the server: protected branch, hook...
    RemoteRejected,
    Rejected,
}

impl PushStatus {
    pub fn is_rejected(self) -> bool {
        matches!(
            self,
            Self::NonFastForward
                | Self::LeaseRejected
                | Self::AlreadyExists
                | Self::RemoteRejected
                | Self::Rejected
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PushedRef {
    /// The address it was pushed to; a remote can have several.
    pub url: String,
    /// `None` for a deletion.
    pub source: Option<String>,
    pub destination: String,
    pub status: PushStatus,
    /// As git words it, such as `a1b2c3d..e4f5a6b` or `[rejected] (non-fast-forward)`.
    pub summary: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PushResult {
    /// Whether no ref was refused.
    pub success: bool,
    pub refs: Vec<PushedRef>,
    /// What the server and git said, such as the link to open a pull request.
    pub messages: String,
}

/// Sends refs to a remote. A refusal of some refs is a result, not an error. Only what is listed is
/// sent: neither `push.default` nor the configured refspecs apply.
pub async fn push(
    git: &Git,
    remote: &RemoteName,
    refs: &[PushRef],
    options: &PushOptions,
) -> Result<PushResult> {
    if refs.is_empty() && !options.all_branches && options.tags != PushTags::All {
        return Err(GitError::invalid("nothing to push"));
    }
    let mut flags = Vec::new();
    let mut refspecs = Vec::new();
    for push in refs {
        let destination = &push.destination;
        let source = match &push.source {
            Some(source) => {
                // Either would change the meaning of the refspec.
                if source.as_str().contains(':') || source.as_str().starts_with('+') {
                    return Err(GitError::invalid(format!("cannot push '{source}'")));
                }
                source.as_str()
            }
            None => "",
        };
        let plus = match &push.force {
            PushForce::No => "",
            PushForce::Yes => "+",
            PushForce::WithLease { expected } => {
                flags.push(format!("--force-with-lease={destination}:{expected}"));
                ""
            }
        };
        refspecs.push(format!("{plus}{source}:{destination}"));
    }
    if options.all_branches {
        refspecs.push("refs/heads/*:refs/heads/*".to_owned());
    }
    for option in &options.push_options {
        let option = no_nul("a push option", option)?;
        // Only the hooks of the server read them, and a dry run does not run any. Git (seen with
        // 2.54) sometimes dies from SIGPIPE when it sends them in a dry run.
        if !options.dry_run {
            flags.push(format!("--push-option={option}"));
        }
    }
    flags.extend(
        [
            (options.set_upstream, "--set-upstream"),
            (options.atomic, "--atomic"),
            (options.dry_run, "--dry-run"),
            (options.no_verify, "--no-verify"),
            (options.tags == PushTags::None, "--no-follow-tags"),
            (options.tags == PushTags::Follow, "--follow-tags"),
            (options.tags == PushTags::All, "--tags"),
        ]
        .iter()
        .filter(|(on, _)| *on)
        .map(|(_, flag)| (*flag).to_owned()),
    );
    if let Some(recurse) = options.recurse_submodules {
        // Push words two of the values differently.
        flags.push(format!(
            "--recurse-submodules={}",
            match recurse {
                RecurseSubmodules::Yes => "on-demand",
                other => other.value(),
            }
        ));
    }
    run_push(git, remote, flags, refspecs).await
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct MirrorPushOptions {
    #[ts(as = "Option<_>", optional)]
    pub dry_run: bool,
    #[ts(as = "Option<_>", optional)]
    pub no_verify: bool,
}

/// Makes all the refs of the remote the same as the local ones, deleting the others, except the
/// restore points, which are neither sent nor deleted. **Destructive** on the server.
pub async fn push_mirror(
    git: &Git,
    remote: &RemoteName,
    options: &MirrorPushOptions,
) -> Result<PushResult> {
    // `--mirror` cannot exclude anything.
    let mut flags = vec!["--prune".to_owned(), "--no-follow-tags".to_owned()];
    if options.dry_run {
        flags.push("--dry-run".to_owned());
    }
    if options.no_verify {
        flags.push("--no-verify".to_owned());
    }
    let refspecs = vec!["+refs/*:refs/*".to_owned(), EXCLUDE_JSI.to_owned()];
    run_push(git, remote, flags, refspecs).await
}

async fn run_push(
    git: &Git,
    remote: &RemoteName,
    flags: Vec<String>,
    refspecs: Vec<String>,
) -> Result<PushResult> {
    // A remote configured as a mirror refuses refspecs.
    let command = git
        .with_config(&format!("remote.{remote}.mirror"), "false")
        .write("push")
        .progress()
        .arg("--porcelain")
        .args(flags)
        .rev(remote)
        .revs(refspecs);
    let line = command.command_line();
    let output = command.output().await?;
    let pushed = parse_push(&output.stdout);
    if !output.success() && !pushed.iter().any(|pushed| pushed.status.is_rejected()) {
        return Err(GitError::from_exit(
            "push",
            line,
            output.exit_code,
            &text::lossy(&output.stdout),
            &output.stderr,
        ));
    }
    Ok(PushResult {
        success: output.success(),
        refs: pushed,
        messages: output.stderr.trim_end().to_owned(),
    })
}

/// Reads `To <url>` followed by `<flag>\t<from>:<to>\t<summary>` lines. Anything else, such as what
/// a hook prints, is skipped.
fn parse_push(stdout: &[u8]) -> Vec<PushedRef> {
    let mut url = String::new();
    let mut refs = Vec::new();
    for line in stdout.split(|byte| *byte == b'\n') {
        if let Some(address) = line.strip_prefix(b"To ") {
            url = crate::runner::redact(&text::lossy(address));
            continue;
        }
        let [flag, b'\t', rest @ ..] = line else {
            continue;
        };
        let Some((names, summary)) = split_once(rest, b'\t') else {
            continue;
        };
        let Some((source, destination)) = split_once(names, b':') else {
            continue;
        };
        let summary = text::lossy(summary);
        // The flag is all that is documented. The reasons are the same from git 2.40 to 2.98, and an
        // unknown one is a plain rejection.
        let status = match flag {
            b' ' => PushStatus::FastForwarded,
            b'+' => PushStatus::Forced,
            b'-' => PushStatus::Deleted,
            b'*' => PushStatus::Created,
            b'=' => PushStatus::UpToDate,
            b'!' if summary.starts_with("[remote rejected]") => PushStatus::RemoteRejected,
            b'!' if summary.contains("(stale info)")
                || summary.contains("(remote ref updated since checkout)") =>
            {
                PushStatus::LeaseRejected
            }
            b'!' if summary.contains("(non-fast-forward)") || summary.contains("(fetch first)") => {
                PushStatus::NonFastForward
            }
            b'!' if summary.contains("(already exists)") => PushStatus::AlreadyExists,
            b'!' => PushStatus::Rejected,
            _ => continue,
        };
        refs.push(PushedRef {
            url: url.clone(),
            source: (!source.is_empty()).then(|| text::escape(source)),
            destination: text::escape(destination),
            status,
            summary,
        });
    }
    refs
}

/// Where git would push a branch, according to the configuration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PushDestination {
    pub remote: String,
    /// Full name of the branch on the remote.
    pub destination: String,
    /// Whether git itself would push there. If not, this is the branch of the same name: with
    /// `push.default = simple`, git refuses when the upstream has another name.
    pub is_configured: bool,
}

/// A suggestion: the configured branch, or the one of the same name. `None` if the branch does not
/// exist or there is no remote to suggest: the user has to choose.
pub async fn push_destination(git: &Git, branch: &BranchName) -> Result<Option<PushDestination>> {
    let output = git
        .read("for-each-ref")
        .arg("--format=%(refname)%00%(push:remotename)%00%(push:remoteref)%00%(push)%00")
        .arg(branch.full_ref())
        .run()
        .await?;
    let found = refs::parse_records(&output, |name, fields| {
        Ok((
            text::escape(name),
            text::escape(fields.next()?),
            text::escape(fields.next()?),
            text::escape(fields.next()?),
        ))
    })?;
    Ok(found
        .into_iter()
        .find(|(name, remote, ..)| *name == branch.full_ref() && !remote.is_empty())
        .map(|(_, remote, remote_ref, tracking_ref)| {
            // Git only fills the first one from `remote.<name>.push`. What `push.default` chooses shows
            // in the second one.
            let configured = if remote_ref.is_empty() {
                tracking_ref
                    .strip_prefix(&format!("refs/remotes/{remote}/"))
                    .map(|name| format!("refs/heads/{name}"))
            } else {
                Some(remote_ref)
            };
            PushDestination {
                remote,
                is_configured: configured.is_some(),
                destination: configured.unwrap_or_else(|| branch.full_ref()),
            }
        }))
}

/// A repository to ask, configured or not.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum RemoteSource {
    Name { name: RemoteName },
    Url { url: RemoteUrl },
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct LsRemoteOptions {
    #[ts(as = "Option<_>", optional)]
    pub branches: bool,
    #[ts(as = "Option<_>", optional)]
    pub tags: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AdvertisedRef {
    pub name: String,
    pub oid: String,
    /// The commit an annotated tag leads to.
    pub peeled: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RemoteRefs {
    /// The default branch, such as `refs/heads/main`.
    pub default_branch: Option<String>,
    pub refs: Vec<AdvertisedRef>,
}

/// The refs of another repository, without downloading anything.
pub async fn ls_remote(
    git: &Git,
    source: &RemoteSource,
    options: &LsRemoteOptions,
) -> Result<RemoteRefs> {
    let command = git
        .read("ls-remote")
        .arg("--symref")
        // The name `--branches` only exists since 2.46.
        .arg_if(options.branches, "--heads")
        .arg_if(options.tags, "--tags");
    let output = match source {
        RemoteSource::Name { name } => command.rev(name),
        RemoteSource::Url { url } => command.rev(url),
    }
    .run()
    .await?;
    let mut found = RemoteRefs::default();
    for line in output.stdout.split(|byte| *byte == b'\n') {
        let Some((value, name)) = split_once(line, b'\t') else {
            continue;
        };
        if let Some(target) = value.strip_prefix(b"ref: ") {
            if name == b"HEAD" {
                found.default_branch = Some(text::escape(target));
            }
        } else if let Some(tag) = name.strip_suffix(b"^{}") {
            let tag = text::escape(tag);
            if let Some(last) = found.refs.last_mut().filter(|last| last.name == tag) {
                last.peeled = Some(text::lossy(value));
            }
        } else {
            found.refs.push(AdvertisedRef {
                name: text::escape(name),
                oid: text::lossy(value),
                peeled: None,
            });
        }
    }
    Ok(found)
}
