//! Rewriting history: one commit and its descendants, or everything.
//!
//! [`plan`] tells exactly what would change, without changing anything. [`execute`] takes this
//! plan, computes the same result again, and does nothing if it differs, for instance because a
//! branch moved. Old commits stay in the repository: only [`purge`] destroys them.
//!
//! **Destructive**: [`execute`] moves refs and changes files of worktrees, so the caller takes a
//! restore point of all the refs and worktrees of the plan first. [`purge`] cannot be undone, and
//! destroys the restore points too.
//!
//! What cannot be done is a [`RewriteRefusal`], not an error, and the repository is then exactly
//! as it was. The hooks `pre-rebase`, `post-rewrite`, `post-checkout` and those of commits do not run. Signatures of rewritten commits and
//! tags are removed, because they cannot be valid any more. Replacement refs (`git replace`) and
//! grafts are ignored: the commits really stored are the ones rewritten. Notes stay attached to the old
//! commits: [`RewriteOutcome::commits`] tells where to copy them.

mod edit;
mod history;
mod objects;
mod pattern;
mod purge;
mod refs;
mod trees;

use std::{collections::HashSet, fs, path::PathBuf};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub use crate::commit::CommitDate;
pub use pattern::{PathGlob, PathPattern, Secret, TextReplacement};
pub use purge::{PurgeImpact, PurgeOutcome, purge, purge_impact};

use crate::{
    diff::patch,
    error::{GitError, GitErrorKind, Result},
    path::RepoPath,
    repo::{self, ObjectFormat, OperationKind},
    runner::Git,
    stage::PartialChange,
    text,
    validate::{FullRefName, Revision},
};
use edit::{Edit, Rewritten};
use history::{Report, TextFilter};
use objects::{Ident, Objects, Oid};
use refs::Ref;

/// What to change.
///
/// It can contain secrets, so it can be received but not sent: the plan does not repeat them.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum Rewrite {
    /// Changes the message, the author or the dates of a commit. No file changes anywhere.
    EditCommit {
        commit: Revision,
        changes: CommitMetadata,
    },
    /// Removes a commit, and its changes from all its descendants. Not for merges.
    DropCommit { commit: Revision },
    /// Replaces a commit by several, the last of which has the same files. Not for merges.
    SplitCommit {
        commit: Revision,
        /// In order. A change chosen twice goes to the first one.
        parts: Vec<CommitPart>,
        /// Message of the commit that receives what is in no part, if something remains. That of
        /// the original commit if not given.
        #[serde(default)]
        #[ts(optional)]
        rest_message: Option<String>,
    },
    /// Moves changes from a commit to one of its ancestors or descendants. Not for merges. The
    /// branches that contain the first of the two commits but not the second one do gain or lose
    /// the changes.
    MoveChanges {
        from: Revision,
        to: Revision,
        changes: Vec<CommitChange>,
    },
    /// Changes all commits.
    FilterHistory { filter: HistoryFilter },
}

/// What is not given does not change.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct CommitMetadata {
    pub message: Option<String>,
    pub author: Option<Identity>,
    pub author_date: Option<CommitDate>,
    pub committer_date: Option<CommitDate>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Identity {
    pub name: String,
    pub email: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CommitPart {
    pub message: String,
    pub changes: Vec<CommitChange>,
}

/// Some of the changes of a commit, as displayed with
/// [`DiffTarget::Commit`](crate::diff::DiffTarget::Commit).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum CommitChange {
    /// All that changes in a file. Its new path if it is renamed.
    File { path: RepoPath },
    /// Some hunks or lines. Selecting all of them is the same as selecting the file.
    Lines { change: PartialChange },
}

/// Changes to all commits, made together in this order. At least one is needed.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct HistoryFilter {
    /// Files and directories to remove, also from the worktrees.
    #[ts(as = "Option<_>", optional)]
    pub remove_paths: Vec<PathPattern>,
    /// Removes the files larger than this, in bytes, also from the worktrees.
    pub remove_larger_than: Option<u64>,
    /// In files and in messages of commits and tags. Not in names of files, people or refs. Binary
    /// files are not changed, but listed in [`RewritePlan::skipped_paths`].
    #[ts(as = "Option<_>", optional)]
    pub replace_text: Vec<TextReplacement>,
    /// Authors, committers and taggers to correct.
    #[ts(as = "Option<_>", optional)]
    pub identities: Vec<IdentityChange>,
    pub directory: Option<DirectoryChange>,
}

/// Works like a line of a mailmap: finds a person by name, by email or by both, whatever the case.
/// Rules with both are tried first, then in order. Only one applies.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct IdentityChange {
    pub name: Option<String>,
    pub email: Option<String>,
    pub new_name: Option<String>,
    pub new_email: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum DirectoryChange {
    /// Keeps only what is in this directory, which becomes the root.
    Extract { path: RepoPath },
    /// Moves everything into this directory.
    MoveInto { path: RepoPath },
}

/// Which refs follow the new commits.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum RewriteScope {
    /// All local branches, and the worktrees that are on no branch.
    Branches,
    /// Tags too.
    BranchesAndTags,
    /// Only these.
    Refs { names: Vec<FullRefName> },
}

/// What becomes of commits left without any change. Commits that were already empty are kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum EmptiedCommits {
    Keep,
    Drop,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct RewriteOptions {
    /// By default the branches, and the tags too for [`Rewrite::FilterHistory`].
    pub scope: Option<RewriteScope>,
    /// By default they are kept, and dropped for [`Rewrite::FilterHistory`].
    pub emptied: Option<EmptiedCommits>,
    /// Leaves the committer and the commit date of all commits as they are. Otherwise they are the
    /// current user and time, as when rebasing. [`Rewrite::FilterHistory`] never changes them.
    #[ts(as = "Option<_>", optional)]
    pub keep_committer: bool,
}

/// What a rewrite would do.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RewritePlan {
    /// The refs that move, with their exact new target.
    pub refs: Vec<RefRewrite>,
    /// Number of commits replaced or dropped.
    pub commits: u32,
    /// Number of commits that nothing replaces.
    pub dropped: u32,
    /// Commits left without any change. Whether they are dropped depends on the options.
    pub emptied: Vec<String>,
    /// Number of commits that lose their signature.
    pub signed_commits: u32,
    /// Names of the tags that lose their signature.
    pub signed_tags: Vec<String>,
    /// Number of old commits that remote-tracking branches contain: they were already pushed.
    pub published_commits: u32,
    /// The remote-tracking branches that contain them. Pushing there will need force.
    pub published_refs: Vec<String>,
    /// Other refs that keep old commits, such as tags that do not move. For
    /// [`Rewrite::FilterHistory`], also those that designate a file or a directory rather than a
    /// commit: they are not filtered, so they can keep what is removed elsewhere.
    pub retained_refs: Vec<String>,
    /// Stashes made on old commits, such as `stash@{0}`. They still work, and keep old commits.
    pub stashes: Vec<String>,
    pub worktrees: Vec<WorktreeRewrite>,
    /// Files and directories removed from some commits. At most 1000 are listed.
    pub removed_paths: Vec<RepoPath>,
    /// Files where text is replaced, limited likewise.
    pub replaced_paths: Vec<RepoPath>,
    /// Binary files that contain text to replace, and keep it. Also those in UTF-16, which git
    /// treats alike. Limited likewise.
    pub skipped_paths: Vec<RepoPath>,
    /// Whether one of these lists is incomplete.
    pub paths_truncated: bool,
    /// The committer of the new commits, kept so that the execution gives the same result.
    pub committer: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum RewrittenRefKind {
    Branch,
    Tag,
    /// The HEAD of a worktree that is on no branch.
    DetachedHead,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RefRewrite {
    /// Full name.
    pub name: String,
    pub kind: RewrittenRefKind,
    pub old: String,
    /// `None` if no commit remains: the ref is deleted.
    pub new: Option<String>,
    /// Whether the files are different.
    pub content_changed: bool,
}

/// A worktree whose current commit changes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WorktreeRewrite {
    pub path: String,
    pub is_current: bool,
    /// `None` if it is on no branch.
    pub branch: Option<String>,
    /// Whether files are updated. Local changes to other files are kept.
    pub content_changed: bool,
    /// Whether its directory is not there, for instance on a disk that is not mounted. Its files
    /// cannot be updated.
    pub is_missing: bool,
}

/// Why nothing was done.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum RewriteRefusal {
    /// This descendant, or the commit that receives changes, conflicts with the rewrite.
    Conflict {
        commit: String,
        paths: Vec<RepoPath>,
    },
    /// Not possible on a merge.
    MergeCommit { commit: String },
    /// Neither commit descends from the other.
    UnrelatedCommits { from: String, to: String },
    /// None of the refs that can move contains this commit.
    NotInScope { commit: String },
    /// This ref would have no commit left.
    NothingLeft { name: String },
    /// The result would be identical.
    NothingChanges,
    /// The history is not complete before this commit: fetch the rest first.
    ShallowBoundary { commit: String },
    /// Finish or abort the operation in this worktree first.
    OperationInProgress {
        worktree: String,
        operation: OperationKind,
    },
    /// Local changes to files that would be updated.
    DirtyWorktree { worktree: String, detail: String },
    /// These refs changed since the plan was made.
    RefsMoved { names: Vec<String> },
    /// The plan does not match the request, or the repository changed: make a new one.
    PlanOutdated,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum PlanResult {
    Ready { plan: Box<RewritePlan> },
    Refused { reason: RewriteRefusal },
}

/// An old commit and those that replace it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CommitMapping {
    pub old: String,
    /// Several for a split commit, in order. None for a dropped one.
    pub new: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RewriteOutcome {
    pub refs: Vec<RefRewrite>,
    /// All the commits that changed, parents first.
    pub commits: Vec<CommitMapping>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum RewriteResult {
    Done { outcome: RewriteOutcome },
    Refused { reason: RewriteRefusal },
}

/// Why a step of the computation ended early.
enum Stop {
    Refused(RewriteRefusal),
    Failed(GitError),
}

impl From<GitError> for Stop {
    fn from(error: GitError) -> Self {
        Self::Failed(error)
    }
}

type Step<T> = Result<T, Stop>;

/// Computes what a rewrite would do. Writes only in a temporary directory, not even unused objects
/// in the repository.
pub async fn plan(git: &Git, rewrite: &Rewrite, options: &RewriteOptions) -> Result<PlanResult> {
    let committer = if options.keep_committer || matches!(rewrite, Rewrite::FilterHistory { .. }) {
        None
    } else {
        let output = git.read("var").arg("GIT_COMMITTER_IDENT").run().await?;
        Some(output.text())
    };
    let repository = Repository::open(git).await?;
    let quarantine = Quarantine::new(&repository)?;
    let objects = Objects::new(quarantine.git.clone(), repository.format);
    match compute(&repository, objects, rewrite, options, committer).await {
        Ok(computed) => Ok(PlanResult::Ready {
            plan: Box::new(computed.plan),
        }),
        Err(Stop::Refused(reason)) => Ok(PlanResult::Refused { reason }),
        Err(Stop::Failed(error)) => Err(error),
    }
}

/// Does what was planned with the same `rewrite` and `options`. **Destructive.**
///
/// Refs move all together, and only if none moved since the plan. Then the files of the worktrees
/// are updated, keeping local changes. If that fails, for instance because a program locks a file,
/// the refs and the other worktrees are put back. Some files of this worktree can then differ.
pub async fn execute(
    git: &Git,
    rewrite: &Rewrite,
    options: &RewriteOptions,
    plan: &RewritePlan,
) -> Result<RewriteResult> {
    match try_execute(git, rewrite, options, plan).await {
        Ok(outcome) => Ok(RewriteResult::Done { outcome }),
        Err(Stop::Refused(reason)) => Ok(RewriteResult::Refused { reason }),
        Err(Stop::Failed(error)) => Err(error),
    }
}

async fn try_execute(
    git: &Git,
    rewrite: &Rewrite,
    options: &RewriteOptions,
    plan: &RewritePlan,
) -> Step<RewriteOutcome> {
    let repository = Repository::open(git).await?;
    let objects = Objects::new(repository.git.clone(), repository.format);
    refs::check_unmoved(&objects, &plan.refs).await?;
    let computed = compute(
        &repository,
        objects,
        rewrite,
        options,
        plan.committer.clone(),
    )
    .await?;
    if computed.plan.refs != plan.refs {
        return Err(Stop::Refused(RewriteRefusal::PlanOutdated));
    }
    let name = match rewrite {
        Rewrite::EditCommit { .. } => "edit commit",
        Rewrite::DropCommit { .. } => "drop commit",
        Rewrite::SplitCommit { .. } => "split commit",
        Rewrite::MoveChanges { .. } => "move changes",
        Rewrite::FilterHistory { .. } => "filter history",
    };
    refs::apply(&repository, &computed, &format!("rewrite: {name}")).await?;
    let commits = computed.commits.iter().map(|(old, new)| CommitMapping {
        old: old.to_string(),
        new: new.iter().map(Oid::to_string).collect(),
    });
    Ok(RewriteOutcome {
        commits: commits.collect(),
        refs: computed.plan.refs,
    })
}

/// What the operations need to know about the repository.
struct Repository {
    /// Sees the commits really stored, without what can hide them: replacement refs, grafts, and
    /// the commit graph, a cache that can be wrong. Git writes a wrong one itself when dates are
    /// far apart, and then lists commits before their parents.
    git: Git,
    format: ObjectFormat,
    common_dir: PathBuf,
    objects_dir: PathBuf,
    /// Commits whose parents are missing.
    shallow: HashSet<Oid>,
}

impl Repository {
    async fn open(git: &Git) -> Result<Self> {
        let git = git
            .with_env("GIT_NO_REPLACE_OBJECTS", "1")
            .with_config("core.commitGraph", "false");
        let info = repo::open(&git).await?;
        let git = git.with_env("GIT_GRAFT_FILE", info.common_dir.join("jsi-git-no-grafts"));
        let mut shallow = HashSet::new();
        if info.info.is_shallow {
            let list = fs::read(info.common_dir.join("shallow"))?;
            for line in list.split(|byte| *byte == b'\n') {
                if !line.is_empty() {
                    shallow.insert(Oid::parse(line)?);
                }
            }
        }
        Ok(Self {
            git,
            format: info.info.object_format,
            objects_dir: info.common_dir.join("objects"),
            common_dir: info.common_dir,
            shallow,
        })
    }
}

/// A temporary place for new objects, from which those of the repository are visible. Git itself
/// does the same while it receives a push.
struct Quarantine {
    git: Git,
    _directory: tempfile::TempDir,
}

impl Quarantine {
    fn new(repository: &Repository) -> Result<Self> {
        let directory = tempfile::Builder::new().prefix("jsi-git-").tempdir()?;
        // The variable is a list, where quotes protect the separator.
        let mut existing = repository
            .objects_dir
            .as_os_str()
            .as_encoded_bytes()
            .to_vec();
        if cfg!(windows) {
            for byte in &mut existing {
                if *byte == b'\\' {
                    *byte = b'/';
                }
            }
        }
        let existing = text::lossy(&patch::quote("", &RepoPath::from_git(existing)));
        Ok(Self {
            git: repository
                .git
                .with_env("GIT_OBJECT_DIRECTORY", directory.path())
                .with_env("GIT_ALTERNATE_OBJECT_DIRECTORIES", existing),
            _directory: directory,
        })
    }
}

/// The complete result of a rewrite, not applied yet.
struct Computed {
    plan: RewritePlan,
    updates: Vec<refs::Update>,
    worktrees: Vec<refs::WorktreeUpdate>,
    commits: Vec<(Oid, Vec<Oid>)>,
}

async fn compute(
    repository: &Repository,
    mut objects: Objects,
    rewrite: &Rewrite,
    options: &RewriteOptions,
    committer: Option<String>,
) -> Step<Computed> {
    let git = &repository.git;
    let committer_ident = match &committer {
        Some(text) => Some(
            Ident::parse(text.as_bytes())
                .filter(|_| !text.contains(['\n', '\0']))
                .ok_or_else(|| GitError::invalid("the committer is not valid"))?,
        ),
        None => None,
    };
    let is_filter = matches!(rewrite, Rewrite::FilterHistory { .. });
    let scope = options.scope.clone().unwrap_or(if is_filter {
        RewriteScope::BranchesAndTags
    } else {
        RewriteScope::Branches
    });
    let emptied = options.emptied.unwrap_or(if is_filter {
        EmptiedCommits::Drop
    } else {
        EmptiedCommits::Keep
    });

    let worktrees = refs::worktrees(git).await?;
    let mut all_refs = refs::read(&objects).await?;
    all_refs.extend(refs::detached_heads(&worktrees));
    let tags = refs::read_tags(&objects, &all_refs).await?;
    let (moving, staying): (Vec<Ref>, Vec<Ref>) = all_refs
        .into_iter()
        .partition(|reference| reference.is_in(&scope));
    if let RewriteScope::Refs { names } = &scope {
        for name in names {
            if !moving
                .iter()
                .any(|found| found.name == name.as_str().as_bytes())
            {
                return Err(GitError::new(
                    GitErrorKind::RevisionNotFound,
                    format!("there is no ref '{name}' that can be rewritten"),
                )
                .into());
            }
        }
    }
    let without_commit: Vec<String> = moving
        .iter()
        .chain(&staying)
        .filter(|reference| is_filter && reference.commit(&tags).is_none())
        .map(|reference| text::escape(&reference.name))
        .collect();
    let tips: Vec<Oid> = moving
        .iter()
        .filter_map(|reference| reference.commit(&tags))
        .collect();

    let no_filter = HistoryFilter::default();
    let mut report = Report::default();
    let mut text_filter = TextFilter::new(&no_filter)?;
    let rewritten = if let Rewrite::FilterHistory { filter } = rewrite {
        text_filter = TextFilter::new(filter)?;
        let (rewritten, found) = history::run(
            &mut objects,
            &tips,
            filter,
            &text_filter,
            emptied,
            &repository.shallow,
        )
        .await?;
        report = found;
        rewritten
    } else {
        let edit = resolve_edit(git, rewrite).await?;
        edit::run(
            &mut objects,
            &tips,
            &edit,
            emptied,
            committer_ident.as_ref(),
            &repository.shallow,
        )
        .await?
    };

    let moved = refs::Moved {
        commits: &rewritten.moved,
        tags: &tags,
        text: &text_filter,
    };
    let (updates, signed_tags) = moved.updates(&mut objects, moving, &worktrees).await?;
    if updates.is_empty() {
        return Err(Stop::Refused(match edit_start(git, rewrite).await? {
            Some(commit) => RewriteRefusal::NotInScope { commit },
            None => RewriteRefusal::NothingChanges,
        }));
    }
    let is_used = |update: &refs::Update| {
        worktrees
            .iter()
            .any(|worktree| worktree.is_on(&update.name))
    };
    if let Some(update) = updates
        .iter()
        .find(|update| update.new.is_none() && (!is_filter || is_used(update)))
    {
        return Err(Stop::Refused(RewriteRefusal::NothingLeft {
            name: text::escape(&update.name),
        }));
    }
    let all_worktrees = worktrees;
    let worktrees = refs::check_worktrees(&objects, &all_worktrees, &updates).await?;

    let affected: HashSet<Oid> = rewritten.commits.iter().map(|(old, _)| *old).collect();
    let (remote, other): (Vec<_>, Vec<_>) = staying
        .iter()
        .filter_map(|reference| Some((text::escape(&reference.name), reference.commit(&tags)?)))
        .partition(|(name, _)| name.starts_with("refs/remotes/"));
    let (published_refs, published_commits) = refs::holders(&objects, &affected, &remote).await?;
    let (mut retained_refs, _) = refs::holders(&objects, &affected, &other).await?;
    retained_refs.extend(without_commit);
    let entries = refs::stashes(git, &all_worktrees).await?;
    let (stashes, _) = refs::holders(&objects, &affected, &entries).await?;

    let Rewritten {
        commits,
        emptied,
        signed,
        ..
    } = rewritten;
    let plan = RewritePlan {
        refs: updates.iter().map(refs::Update::to_dto).collect(),
        commits: commits.len() as u32,
        dropped: commits.iter().filter(|(_, new)| new.is_empty()).count() as u32,
        emptied: emptied.iter().map(Oid::to_string).collect(),
        signed_commits: signed,
        signed_tags,
        published_commits,
        published_refs,
        retained_refs,
        stashes,
        worktrees: worktrees.iter().map(|update| update.dto.clone()).collect(),
        paths_truncated: [&report.removed, &report.replaced, &report.skipped]
            .iter()
            .any(|paths| paths.is_truncated),
        removed_paths: report.removed.list.into_iter().collect(),
        replaced_paths: report.replaced.list.into_iter().collect(),
        skipped_paths: report.skipped.list.into_iter().collect(),
        committer,
    };
    Ok(Computed {
        plan,
        updates,
        worktrees,
        commits,
    })
}

/// The id of the commit a request is about, for messages.
async fn edit_start(git: &Git, rewrite: &Rewrite) -> Result<Option<String>> {
    let commit = match rewrite {
        Rewrite::EditCommit { commit, .. }
        | Rewrite::DropCommit { commit }
        | Rewrite::SplitCommit { commit, .. } => commit,
        Rewrite::MoveChanges { from, .. } => from,
        Rewrite::FilterHistory { .. } => return Ok(None),
    };
    repo::resolve(git, commit).await.map(Some)
}

async fn resolve_edit<'a>(git: &Git, rewrite: &'a Rewrite) -> Step<Edit<'a>> {
    let resolve = async |revision: &Revision| -> Result<Oid> {
        Oid::parse(repo::resolve(git, revision).await?.as_bytes())
    };
    Ok(match rewrite {
        Rewrite::EditCommit { commit, changes } => Edit::Metadata(resolve(commit).await?, changes),
        Rewrite::DropCommit { commit } => Edit::Drop(resolve(commit).await?),
        Rewrite::SplitCommit {
            commit,
            parts,
            rest_message,
        } => {
            if parts.is_empty() {
                return Err(GitError::invalid("there is no part to split into").into());
            }
            Edit::Split(resolve(commit).await?, parts, rest_message.as_deref())
        }
        Rewrite::MoveChanges { from, to, changes } => {
            let (from, to) = (resolve(from).await?, resolve(to).await?);
            if from == to {
                return Err(GitError::invalid("the changes are already in this commit").into());
            }
            let is_ancestor = async |ancestor: Oid, of: Oid| -> Result<bool> {
                let output = git
                    .read("merge-base")
                    .arg("--is-ancestor")
                    .revs([ancestor.to_string(), of.to_string()])
                    .ok_codes(&[0, 1])
                    .run()
                    .await?;
                Ok(output.success())
            };
            let backwards = is_ancestor(to, from).await?;
            if !backwards && !is_ancestor(from, to).await? {
                return Err(Stop::Refused(RewriteRefusal::UnrelatedCommits {
                    from: from.to_string(),
                    to: to.to_string(),
                }));
            }
            Edit::Move {
                from,
                to,
                changes,
                backwards,
            }
        }
        Rewrite::FilterHistory { .. } => {
            return Err(GitError::invalid("not a change of one commit").into());
        }
    })
}
