//! Merging branches, and knowing beforehand what would be in conflict.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    commit::{self, CommitOptions, Signing, commit_tree},
    diff::DiffAlgorithm,
    error::{GitError, Result},
    message::{clean, unattended},
    outcome::{
        AutostashWatch, ContinueOptions, Finished, OperationResult, check_can_start,
        check_no_conflict, conclude, is_in_progress, not_in_progress,
    },
    parse::{Fields, split_once},
    path::RepoPath,
    repo::{self, OperationKind},
    runner::{Cmd, Feature, Git},
    status::ConflictKind,
    text,
    validate::{BranchName, Revision, no_nul},
};

/// The algorithm that combines the changes of both sides.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MergeStrategy {
    /// The normal one.
    Ort,
    Resolve,
    /// For more than two branches, without conflicts.
    Octopus,
    /// Keeps our content and only records the merge.
    Ours,
    /// Finds by itself that one side is in a subdirectory of the other.
    Subtree,
}

/// The side that wins where both changed the same lines.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum FavoredSide {
    Ours,
    /// In a rebase, this is the commit being applied.
    Theirs,
}

/// Changes in spaces that do not count as changes when merging.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum IgnoredWhitespace {
    CarriageReturnAtLineEnd,
    AtLineEnd,
    Amount,
    All,
}

/// How to merge contents, for merges, rebases, cherry-picks and reverts.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct StrategyOptions {
    pub strategy: Option<MergeStrategy>,
    pub favor: Option<FavoredSide>,
    pub ignore_whitespace: Option<IgnoredWhitespace>,
    /// Converts line endings and other filtered content of all sides before comparing them.
    #[ts(as = "Option<_>", optional)]
    pub renormalize: bool,
    /// How similar two files must be to count as renamed, in percent. 0 disables the detection.
    pub rename_threshold: Option<u8>,
    pub diff_algorithm: Option<DiffAlgorithm>,
    /// Merges the other side into this directory.
    pub subtree: Option<RepoPath>,
}

impl StrategyOptions {
    pub(crate) fn apply(&self, cmd: Cmd) -> Result<Cmd> {
        let mut options: Vec<String> = Vec::new();
        options.extend(self.favor.map(|side| {
            match side {
                FavoredSide::Ours => "ours",
                FavoredSide::Theirs => "theirs",
            }
            .to_owned()
        }));
        options.extend(self.ignore_whitespace.map(|ignored| {
            match ignored {
                IgnoredWhitespace::CarriageReturnAtLineEnd => "ignore-cr-at-eol",
                IgnoredWhitespace::AtLineEnd => "ignore-space-at-eol",
                IgnoredWhitespace::Amount => "ignore-space-change",
                IgnoredWhitespace::All => "ignore-all-space",
            }
            .to_owned()
        }));
        if self.renormalize {
            options.push("renormalize".to_owned());
        }
        options.extend(self.rename_threshold.map(|percent| match percent {
            0 => "no-renames".to_owned(),
            percent => format!("find-renames={}%", percent.min(100)),
        }));
        options.extend(
            self.diff_algorithm
                .map(|algorithm| format!("diff-algorithm={}", algorithm.as_str())),
        );
        if let Some(directory) = &self.subtree {
            let directory = std::str::from_utf8(directory.as_bytes())
                .map_err(|_| GitError::invalid("the subtree path is not valid UTF-8"))?;
            options.push(format!("subtree={}", directory.trim_end_matches('/')));
        }
        Ok(cmd
            .opt(
                "--strategy=",
                self.strategy.map(|strategy| match strategy {
                    MergeStrategy::Ort => "ort",
                    MergeStrategy::Resolve => "resolve",
                    MergeStrategy::Octopus => "octopus",
                    MergeStrategy::Ours => "ours",
                    MergeStrategy::Subtree => "subtree",
                }),
            )
            .args(
                options
                    .iter()
                    .map(|option| format!("--strategy-option={option}")),
            ))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum FastForward {
    /// Moves the branch without a merge commit if it has no commit of its own.
    Allow,
    /// Always creates a merge commit.
    Never,
    /// Fails with [`NonFastForward`](crate::GitErrorKind::NonFastForward) if a merge commit is
    /// needed.
    Only,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct MergeOptions {
    /// The one git proposes if not given.
    pub message: Option<String>,
    /// As configured if not given.
    pub fast_forward: Option<FastForward>,
    /// Puts all changes in the index, for the user to commit as one ordinary commit.
    #[ts(as = "Option<_>", optional)]
    pub squash: bool,
    /// Stops before creating the merge commit. A fast-forward still happens.
    #[ts(as = "Option<_>", optional)]
    pub no_commit: bool,
    #[ts(as = "Option<_>", optional)]
    pub strategy: StrategyOptions,
    /// Adds the subjects of at most this many merged commits to the message.
    pub log: Option<u32>,
    #[ts(as = "Option<_>", optional)]
    pub signoff: bool,
    #[ts(as = "Option<_>", optional)]
    pub signing: Signing,
    /// Refuses to merge a tip that has no valid signature.
    #[ts(as = "Option<_>", optional)]
    pub verify_signatures: bool,
    #[ts(as = "Option<_>", optional)]
    pub allow_unrelated_histories: bool,
    /// Sets uncommitted changes aside during the merge. As configured if not given.
    pub autostash: Option<bool>,
    /// Skips the `pre-merge-commit` and `commit-msg` hooks.
    #[ts(as = "Option<_>", optional)]
    pub no_verify: bool,
}

/// Merges one commit, or several at once (an octopus merge), into the current branch.
///
/// **Destructive** in that the branch moves: the caller takes a restore point first.
pub async fn merge(
    git: &Git,
    revisions: &[Revision],
    options: &MergeOptions,
) -> Result<OperationResult> {
    if revisions.is_empty() {
        return Err(GitError::invalid("nothing to merge is selected"));
    }
    check_can_start(git, &[OperationKind::Merge]).await?;
    let head_before = repo::try_resolve(git, &Revision::head()).await?;

    // The default message quotes the names as they are given here.
    let mut names = Vec::with_capacity(revisions.len());
    for revision in revisions {
        names.push(short_name(git, revision).await?);
    }

    // `branch.<name>.mergeOptions` can set any option: those with a meaning for the caller are
    // always given.
    let mut cmd = unattended(git)
        .write("merge")
        .progress()
        .arg("--no-edit")
        .args(match (options.squash, options.no_commit) {
            // Implies `--no-commit`, and refuses `--commit`.
            (true, _) => &["--squash"][..],
            (false, true) => &["--no-squash", "--no-commit"],
            (false, false) => &["--no-squash", "--commit"],
        })
        .args(options.fast_forward.map(|mode| match mode {
            FastForward::Allow => "--ff",
            FastForward::Never => "--no-ff",
            FastForward::Only => "--ff-only",
        }))
        .opt("--log=", options.log)
        .arg_if(options.signoff, "--signoff")
        .args(options.signing.arg()?)
        .arg_if(options.verify_signatures, "--verify-signatures")
        .arg_if(
            options.allow_unrelated_histories,
            "--allow-unrelated-histories",
        )
        .args(options.autostash.map(|enabled| {
            if enabled {
                "--autostash"
            } else {
                "--no-autostash"
            }
        }))
        .arg_if(options.no_verify, "--no-verify");
    if options.squash && options.no_commit {
        return Err(GitError::invalid("a squash never commits"));
    }
    if let Some(message) = &options.message {
        if options.squash {
            return Err(GitError::invalid(
                "a squash is committed separately, with its message",
            ));
        }
        cmd = cmd.arg(format!("--message={}", clean(message)?));
    }
    let cmd = options.strategy.apply(cmd)?.revs(names);
    // A squash moves nothing, even when there was something to merge.
    let mut has_news = false;
    if options.squash
        && let Some(head) = &head_before
    {
        for revision in revisions {
            let theirs = repo::resolve(git, revision).await?;
            has_news |= !is_ancestor(git, &theirs, head).await?;
        }
    }
    let finished = Finished::run(git, cmd, "merge").await?;
    let is_ready = has_news && finished.output.success();
    let mut result = conclude(git, OperationKind::Merge, head_before.as_deref(), finished).await?;
    if is_ready {
        result.outcome = crate::outcome::OperationOutcome::ReadyToCommit;
    }
    Ok(result)
}

/// `main` rather than `refs/heads/main`, unless something else has this name.
async fn short_name(git: &Git, revision: &Revision) -> Result<String> {
    if !revision.as_str().starts_with("refs/") {
        return Ok(revision.as_str().to_owned());
    }
    let output = git
        .read("rev-parse")
        .arg("--abbrev-ref=strict")
        .rev(revision)
        .output()
        .await?;
    // Newer versions print the marker of the options too.
    let text = output.text();
    let name = text.lines().last().unwrap_or_default();
    let is_usable = output.success() && !name.is_empty() && !name.starts_with('-');
    Ok(if is_usable { name } else { revision.as_str() }.to_owned())
}

/// Commits the merge in progress, once the conflicts are resolved.
///
/// This is an ordinary commit: use [`commit::commit`] for more options. If a hook refuses, fails
/// with [`HookFailed`](crate::GitErrorKind::HookFailed), and the merge remains in progress.
pub async fn continue_merge(git: &Git, options: &ContinueOptions) -> Result<OperationResult> {
    check_in_progress(git).await?;
    check_no_conflict(git).await?;
    let autostash = AutostashWatch::new(git).await?;
    let done = commit::commit(
        git,
        &CommitOptions {
            message: options.message.clone(),
            no_verify: options.no_verify,
            ..CommitOptions::default()
        },
    )
    .await?;
    Ok(OperationResult {
        outcome: crate::outcome::OperationOutcome::Completed { head: done.oid },
        autostash_conflict: autostash.kept(git).await?.is_some(),
        output: done.output,
    })
}

/// Goes back to the state before the merge. **Destructive**: resolutions are lost.
pub async fn abort_merge(git: &Git) -> Result<()> {
    check_in_progress(git).await?;
    git.write("merge").arg("--abort").run().await?;
    Ok(())
}

/// Forgets the merge but keeps the index and the worktree. The next commit is an ordinary one.
pub async fn quit_merge(git: &Git) -> Result<()> {
    check_in_progress(git).await?;
    git.write("merge").arg("--quit").run().await?;
    Ok(())
}

async fn check_in_progress(git: &Git) -> Result<()> {
    let git_dir = repo::git_dir(git).await?;
    if is_in_progress(git, &git_dir, OperationKind::Merge).await? {
        Ok(())
    } else {
        Err(not_in_progress("merge"))
    }
}

/// What a merge would do to the current branch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MergeRelation {
    /// Everything is already there.
    UpToDate,
    /// The branch has no commit of its own: it can simply move.
    FastForward,
    Diverged,
    /// The histories have no common commit: this needs
    /// [`MergeOptions::allow_unrelated_histories`].
    Unrelated,
}

/// A file that a merge would leave in conflict.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ExpectedConflict {
    pub path: RepoPath,
    pub kind: ConflictKind,
    /// Like [`ConflictedFile::cause`](crate::conflict::ConflictedFile::cause).
    pub cause: Option<String>,
    /// Like [`ConflictedFile::related`](crate::conflict::ConflictedFile::related).
    pub related: Vec<RepoPath>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MergePreview {
    pub relation: MergeRelation,
    pub conflicts: Vec<ExpectedConflict>,
    /// The first revision that conflicts, when several are merged. The following ones were not
    /// tried.
    pub conflicting_revision: Option<u32>,
    /// A commit with the result, that no ref leads to: compare it with HEAD to show what the merge
    /// would change. Files in conflict contain conflict markers.
    pub result: String,
}

/// Merges without touching anything, to know what would happen.
///
/// Several revisions are merged one after the other. Git refuses an octopus merge with conflicts.
pub async fn preview(
    git: &Git,
    revisions: &[Revision],
    strategy: &StrategyOptions,
) -> Result<MergePreview> {
    if revisions.is_empty() {
        return Err(GitError::invalid("nothing to merge is selected"));
    }
    let mut preview = MergePreview {
        relation: MergeRelation::UpToDate,
        conflicts: Vec::new(),
        conflicting_revision: None,
        result: repo::resolve(git, &Revision::head()).await?,
    };
    // Works even if the user has no identity yet.
    let nobody = ["AUTHOR", "COMMITTER"]
        .iter()
        .fold(git.clone(), |git, role| {
            git.with_env(format!("GIT_{role}_NAME"), "jsi-git")
                .with_env(format!("GIT_{role}_EMAIL"), "jsi-git")
        });
    for (index, revision) in revisions.iter().enumerate() {
        let theirs = repo::resolve(git, revision).await?;
        if is_ancestor(git, &theirs, &preview.result).await? {
            continue;
        }
        if is_ancestor(git, &preview.result, &theirs).await? {
            preview.result = theirs;
            if preview.relation == MergeRelation::UpToDate {
                preview.relation = MergeRelation::FastForward;
            }
            continue;
        }
        let has_base = git
            .read("merge-base")
            .revs([&preview.result, &theirs])
            .ok_codes(&[0, 1])
            .run()
            .await?
            .success();
        if preview.relation != MergeRelation::Unrelated {
            preview.relation = if has_base {
                MergeRelation::Diverged
            } else {
                MergeRelation::Unrelated
            };
        }
        let merged = merge_tree(git, &preview.result, &theirs, None, strategy).await?;
        preview.result =
            commit_tree(&nobody, &merged.tree, &[preview.result, theirs], "preview").await?;
        if !merged.conflicts.is_empty() {
            preview.conflicts = merged.conflicts;
            preview.conflicting_revision = Some(index as u32);
            break;
        }
    }
    Ok(preview)
}

pub(crate) async fn is_ancestor(git: &Git, ancestor: &str, descendant: &str) -> Result<bool> {
    let output = git
        .read("merge-base")
        .arg("--is-ancestor")
        .revs([ancestor, descendant])
        .ok_codes(&[0, 1])
        .run()
        .await?;
    Ok(output.success())
}

pub(crate) struct MergedTree {
    pub tree: String,
    pub conflicts: Vec<ExpectedConflict>,
}

/// Runs `git merge-tree`, with another base than the merge base if given.
pub(crate) async fn merge_tree(
    git: &Git,
    ours: &str,
    theirs: &str,
    base: Option<&str>,
    strategy: &StrategyOptions,
) -> Result<MergedTree> {
    // A read, though it adds objects that nothing refers to.
    let mut cmd = git
        .read("merge-tree")
        .args([
            "--write-tree",
            "-z",
            "--messages",
            "--allow-unrelated-histories",
        ])
        .opt("--merge-base=", base);
    // Without them the preview is only less precise.
    if git.supports(Feature::MergeTreeOptions) {
        let options = StrategyOptions {
            strategy: None,
            ..strategy.clone()
        };
        cmd = options.apply(cmd)?;
    }
    let output = cmd.revs([ours, theirs]).ok_codes(&[0, 1]).run().await?;
    parse_merge_tree(output.nul_fields())
}

fn parse_merge_tree<'a>(fields: impl Iterator<Item = &'a [u8]>) -> Result<MergedTree> {
    const WHAT: &str = "the merge preview";
    let mut fields = Fields::new(WHAT, fields);
    let tree = fields.next_string()?;

    let mut stages: Vec<(RepoPath, u8)> = Vec::new();
    while let Some(entry) = fields.maybe_next().filter(|entry| !entry.is_empty()) {
        // <mode> <id> <stage>\t<path>
        let (entry_info, path) =
            split_once(entry, b'\t').ok_or_else(|| GitError::parse(WHAT, entry.escape_ascii()))?;
        let stage = match entry_info.last() {
            Some(stage @ b'1'..=b'3') => stage - b'0',
            _ => return Err(GitError::parse(WHAT, entry.escape_ascii())),
        };
        stages.push((RepoPath::from_git(path), stage));
    }

    let mut causes: Vec<(Vec<RepoPath>, String)> = Vec::new();
    while let Some(count) = fields.maybe_next() {
        let count: usize = text::lossy(count)
            .parse()
            .map_err(|_| GitError::parse(WHAT, count.escape_ascii()))?;
        let mut paths = Vec::new();
        for _ in 0..count {
            paths.push(RepoPath::from_git(fields.next()?));
        }
        // Documented as stable, unlike the message.
        let title = text::lossy(fields.next()?);
        fields.next()?; // The whole message
        if let Some(cause) = title
            .strip_prefix("CONFLICT (")
            .and_then(|rest| rest.strip_suffix(')'))
        {
            causes.push((paths, cause.to_owned()));
        }
    }

    let conflicts = group_stages(&stages)
        .into_iter()
        .map(|(path, kind)| {
            // A file can have several: the first is the most specific, except for `contents`.
            let mut found = causes.iter().filter(|(paths, _)| paths.contains(&path));
            let first = found.clone().find(|(_, cause)| cause != "contents");
            let cause = first.or_else(|| found.next());
            ExpectedConflict {
                kind,
                cause: cause.map(|(_, cause)| cause.clone()),
                related: cause
                    .into_iter()
                    .flat_map(|(paths, _)| paths)
                    .filter(|other| **other != path)
                    .cloned()
                    .collect(),
                path,
            }
        })
        .collect();
    Ok(MergedTree { tree, conflicts })
}

/// The kind of conflict of each path, from the stages it has, which come in order.
fn group_stages(stages: &[(RepoPath, u8)]) -> Vec<(RepoPath, ConflictKind)> {
    stages
        .chunk_by(|(left, _), (right, _)| left == right)
        .map(|group| {
            let has = |wanted: u8| group.iter().any(|(_, stage)| *stage == wanted);
            (group[0].0.clone(), conflict_kind(has(1), has(2), has(3)))
        })
        .collect()
}

/// What each side did, from the versions that exist.
pub(crate) fn conflict_kind(base: bool, ours: bool, theirs: bool) -> ConflictKind {
    match (base, ours, theirs) {
        (true, true, true) => ConflictKind::BothModified,
        (false, true, true) => ConflictKind::BothAdded,
        (true, false, true) => ConflictKind::DeletedByUs,
        (true, true, false) => ConflictKind::DeletedByThem,
        (false, true, false) => ConflictKind::AddedByUs,
        (false, false, true) => ConflictKind::AddedByThem,
        (_, false, false) => ConflictKind::BothDeleted,
    }
}

/// The message git would propose for a merge, to let the user change it beforehand.
pub async fn default_message(
    git: &Git,
    revisions: &[Revision],
    into: Option<&BranchName>,
) -> Result<String> {
    let mut lines = String::new();
    for revision in revisions {
        let oid = repo::resolve(git, revision).await?;
        let name = short_name(git, revision).await?;
        let full = git
            .read("rev-parse")
            .arg("--symbolic-full-name")
            .rev(revision)
            .output()
            .await?
            .text();
        let full = full.lines().last().unwrap_or_default();
        let kind = if full.starts_with("refs/heads/") {
            "branch "
        } else if full.starts_with("refs/remotes/") {
            "remote-tracking branch "
        } else if full.starts_with("refs/tags/") {
            "tag "
        } else {
            "commit "
        };
        lines.push_str(&format!("{oid}\t\t{kind}'{name}' of .\n"));
    }
    let output = git
        .read("fmt-merge-msg")
        .opt("--into-name=", into)
        .stdin(no_nul("a name", &lines)?)
        .run()
        .await?;
    Ok(output.text())
}
