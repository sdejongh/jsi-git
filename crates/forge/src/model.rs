//! Platform-neutral data types exchanged with the UI.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::error::ForgeError;

macro_rules! dto {
    ($($item:item)*) => {$(
        #[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
        #[serde(rename_all = "camelCase")]
        #[ts(export, export_to = "forge/")]
        $item
    )*};
}

macro_rules! dto_enum {
    ($($item:item)*) => {$(
        #[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
        #[serde(rename_all = "camelCase")]
        #[ts(export, export_to = "forge/")]
        $item
    )*};
}

dto_enum! {
    pub enum PlatformKind {
        #[default]
        #[serde(rename = "github")]
        GitHub,
        #[serde(rename = "gitlab")]
        GitLab,
        Gitea,
        /// Forgejo, including Codeberg.
        Forgejo,
    }

    pub enum MergeMethod {
        #[default]
        Merge,
        Squash,
        Rebase,
        /// Rebase followed by a merge commit (Gitea, Forgejo).
        RebaseMerge,
        FastForward,
    }

    pub enum Visibility {
        Public,
        #[default]
        Private,
        Internal,
    }

    /// Which repositories to list.
    pub enum RepoScope {
        /// Repositories the user owns or is a member of.
        #[default]
        Mine,
        /// Everything visible on the server.
        All,
    }

    pub enum PullRequestState {
        #[default]
        Open,
        Closed,
        Merged,
    }

    pub enum PullRequestStateFilter {
        #[default]
        Open,
        /// Closed without being merged.
        Closed,
        Merged,
        All,
    }

    pub enum IssueState {
        #[default]
        Open,
        Closed,
    }

    pub enum IssueStateFilter {
        #[default]
        Open,
        Closed,
        All,
    }

    pub enum ReviewVerdict {
        #[default]
        Comment,
        Approve,
        RequestChanges,
    }

    pub enum ReviewState {
        #[default]
        Commented,
        Approved,
        ChangesRequested,
        Dismissed,
        Pending,
    }

    pub enum ChangeStatus {
        Added,
        #[default]
        Modified,
        Removed,
        Renamed,
        Copied,
    }

    pub enum CiState {
        Pending,
        Running,
        Success,
        Failure,
        Cancelled,
        Skipped,
        Manual,
        Neutral,
        #[default]
        Unknown,
    }

    /// What a number refers to, for platforms that number issues and pull requests apart.
    pub enum Subject {
        #[default]
        Issue,
        PullRequest,
    }
}

dto! {
    /// What the platform can do, so that the UI hides the rest.
    pub struct Capabilities {
        pub draft_pull_requests: bool,
        pub reviewers: bool,
        pub request_changes: bool,
        pub resolve_threads: bool,
        pub merge_methods: Vec<MergeMethod>,
        pub delete_branch_on_merge: bool,
        pub internal_visibility: bool,
        pub fork_with_name: bool,
        pub rerun_run: bool,
        pub rerun_failed_jobs: bool,
        pub rerun_job: bool,
        pub draft_releases: bool,
        pub prereleases: bool,
        /// Whether `current_user` can tell which scopes a token lacks.
        pub scope_detection: bool,
    }

    pub struct User {
        #[ts(type = "number")]
        pub id: u64,
        pub login: String,
        pub name: Option<String>,
        pub avatar_url: Option<String>,
        pub web_url: Option<String>,
    }

    /// The owner of the token.
    pub struct CurrentUser {
        pub user: User,
        /// `None` when the platform does not report scopes.
        pub scopes: Option<Vec<String>>,
        /// Scopes the application needs and the token lacks.
        pub missing_scopes: Vec<String>,
    }

    /// Identifies a repository on a server.
    pub struct RepoRef {
        /// User, organisation or group path (`group/subgroup` on GitLab).
        pub owner: String,
        pub name: String,
    }

    pub struct Repository {
        #[ts(type = "number")]
        pub id: u64,
        pub repo: RepoRef,
        pub full_name: String,
        pub description: Option<String>,
        pub visibility: Visibility,
        pub fork: bool,
        /// Full name of the repository this one was forked from.
        pub parent: Option<String>,
        pub archived: bool,
        pub default_branch: Option<String>,
        pub web_url: String,
        pub clone_url_https: String,
        pub clone_url_ssh: String,
        pub stars: u32,
        pub updated_at: Option<String>,
        /// Empty when the platform does not say (listings on GitHub).
        pub merge_methods: Vec<MergeMethod>,
    }

    /// Where repositories can be created: the user, or an organisation or group.
    pub struct Owner {
        /// Full path of the group on GitLab.
        pub login: String,
        pub name: Option<String>,
    }

    #[derive(Default)]
    pub struct RepoQuery {
        pub search: Option<String>,
        pub scope: RepoScope,
        /// Opaque value taken from [`Page::next`].
        pub cursor: Option<String>,
        pub per_page: Option<u32>,
    }

    pub struct NewRepository {
        pub name: String,
        /// Organisation or group; the user's own namespace when absent.
        pub owner: Option<String>,
        pub description: Option<String>,
        pub visibility: Visibility,
        /// Create an initial commit with a README.
        pub auto_init: bool,
    }

    #[derive(Default)]
    pub struct ForkOptions {
        /// Organisation or group to fork into.
        pub owner: Option<String>,
        pub name: Option<String>,
    }

    pub struct Label {
        pub name: String,
        /// `#rrggbb`.
        pub color: Option<String>,
        pub description: Option<String>,
    }

    pub struct PullRequest {
        #[ts(type = "number")]
        pub number: u64,
        pub title: String,
        pub body: String,
        pub state: PullRequestState,
        pub draft: bool,
        pub author: Option<User>,
        /// Absent in filtered listings of GitHub and Gitea; `get_pull_request` has it.
        pub source_branch: Option<String>,
        pub target_branch: Option<String>,
        pub head_sha: Option<String>,
        /// A commit from which the comparison starts: the changes are those between its merge base
        /// with the head, and the head. Still right once merged, unlike the target branch.
        pub base_sha: Option<String>,
        pub from_fork: bool,
        /// The repository of the source branch, when the platform names it.
        pub source_repo: Option<RepoRef>,
        pub labels: Vec<Label>,
        pub assignees: Vec<User>,
        /// Reviewers whose review is requested.
        pub reviewers: Vec<User>,
        pub mergeable: Option<bool>,
        pub web_url: String,
        /// Ref of the server holding the head, to fetch it locally.
        pub head_ref: String,
        pub created_at: Option<String>,
        pub updated_at: Option<String>,
    }

    #[derive(Default)]
    pub struct PullRequestFilter {
        pub state: PullRequestStateFilter,
        pub search: Option<String>,
        pub labels: Vec<String>,
        pub author: Option<String>,
        pub target_branch: Option<String>,
        pub cursor: Option<String>,
        pub per_page: Option<u32>,
    }

    #[derive(Default)]
    pub struct NewPullRequest {
        pub title: String,
        pub body: String,
        pub source_branch: String,
        /// The fork holding `source_branch`; absent when it is the target repository.
        pub source_repo: Option<RepoRef>,
        pub target_branch: String,
        pub draft: bool,
        /// Logins.
        pub reviewers: Vec<String>,
        pub labels: Vec<String>,
    }

    /// The pull request exists; `warnings` lists the follow-up steps that failed.
    pub struct CreatedPullRequest {
        pub pull_request: PullRequest,
        pub warnings: Vec<ForgeError>,
    }

    pub struct Commit {
        pub sha: String,
        pub message: String,
        pub author_name: String,
        pub author_email: Option<String>,
        pub date: Option<String>,
    }

    pub struct ChangedFile {
        pub path: String,
        pub previous_path: Option<String>,
        pub status: ChangeStatus,
        pub additions: u32,
        pub deletions: u32,
        /// Unified diff hunks, when the platform returns them.
        pub patch: Option<String>,
    }

    pub struct Comment {
        #[ts(type = "number")]
        pub id: u64,
        pub author: Option<User>,
        pub body: String,
        pub created_at: Option<String>,
        pub updated_at: Option<String>,
        pub web_url: Option<String>,
    }

    /// A discussion: general when `path` is absent, attached to a diff otherwise.
    pub struct ReviewThread {
        pub id: String,
        /// `None` when the platform does not expose resolution.
        pub resolved: Option<bool>,
        pub path: Option<String>,
        pub old_line: Option<u32>,
        pub new_line: Option<u32>,
        pub comments: Vec<Comment>,
    }

    pub struct Review {
        pub id: String,
        pub author: Option<User>,
        pub state: ReviewState,
        pub body: String,
        pub submitted_at: Option<String>,
    }

    /// A comment on a line of a diff. Set `new_line` for an added line, `old_line`
    /// for a removed one, and both for an unchanged line.
    pub struct DiffComment {
        pub body: String,
        pub path: String,
        /// Path before a rename.
        pub old_path: Option<String>,
        pub old_line: Option<u32>,
        pub new_line: Option<u32>,
    }

    #[derive(Default)]
    pub struct NewReview {
        pub verdict: ReviewVerdict,
        pub body: String,
        pub comments: Vec<DiffComment>,
        /// Head commit that was reviewed.
        pub commit_sha: Option<String>,
    }

    /// The main action succeeded; `warnings` lists the secondary steps that failed.
    #[derive(Default)]
    pub struct ActionOutcome {
        pub warnings: Vec<ForgeError>,
    }

    #[derive(Default)]
    pub struct MergeOptions {
        pub method: MergeMethod,
        pub commit_title: Option<String>,
        pub commit_message: Option<String>,
        /// Refuse to merge if the head moved.
        pub expected_head_sha: Option<String>,
        pub delete_branch: bool,
    }

    pub struct Issue {
        #[ts(type = "number")]
        pub number: u64,
        pub title: String,
        pub body: String,
        pub state: IssueState,
        pub author: Option<User>,
        pub labels: Vec<Label>,
        pub assignees: Vec<User>,
        pub comment_count: u32,
        pub web_url: String,
        pub created_at: Option<String>,
        pub updated_at: Option<String>,
    }

    #[derive(Default)]
    pub struct IssueFilter {
        pub state: IssueStateFilter,
        pub search: Option<String>,
        pub labels: Vec<String>,
        pub assignee: Option<String>,
        pub author: Option<String>,
        pub cursor: Option<String>,
        pub per_page: Option<u32>,
    }

    #[derive(Default)]
    pub struct NewIssue {
        pub title: String,
        pub body: String,
        pub labels: Vec<String>,
        /// Logins.
        pub assignees: Vec<String>,
    }

    /// One check or status reported on a commit.
    pub struct Check {
        pub name: String,
        pub state: CiState,
        pub description: Option<String>,
        pub url: Option<String>,
    }

    pub struct CommitStatus {
        /// `None` when nothing reported on the commit.
        pub state: Option<CiState>,
        pub checks: Vec<Check>,
    }

    pub struct CiRun {
        #[ts(type = "number")]
        pub id: u64,
        pub name: String,
        pub state: CiState,
        pub branch: Option<String>,
        pub sha: String,
        pub event: Option<String>,
        pub web_url: Option<String>,
        pub created_at: Option<String>,
        pub updated_at: Option<String>,
    }

    #[derive(Default)]
    pub struct RunFilter {
        pub branch: Option<String>,
        pub sha: Option<String>,
        pub cursor: Option<String>,
        pub per_page: Option<u32>,
    }

    pub struct CiJob {
        #[ts(type = "number")]
        pub id: u64,
        #[ts(type = "number")]
        pub run_id: u64,
        pub name: String,
        pub stage: Option<String>,
        pub state: CiState,
        /// Page showing the log.
        pub log_url: Option<String>,
        pub started_at: Option<String>,
        pub finished_at: Option<String>,
    }

    #[derive(Copy)]
    #[serde(tag = "target", rename_all_fields = "camelCase")]
    pub enum RerunTarget {
        /// The whole run or pipeline. GitLab only retries its failed jobs.
        Run {
            #[ts(type = "number")]
            run_id: u64,
        },
        FailedJobs {
            #[ts(type = "number")]
            run_id: u64,
        },
        Job {
            #[ts(type = "number")]
            run_id: u64,
            #[ts(type = "number")]
            job_id: u64,
        },
    }

    pub struct Release {
        pub tag_name: String,
        pub name: String,
        pub body: String,
        pub draft: bool,
        pub prerelease: bool,
        pub author: Option<User>,
        pub web_url: Option<String>,
        pub created_at: Option<String>,
        pub published_at: Option<String>,
    }

    #[derive(Default)]
    pub struct NewRelease {
        pub tag_name: String,
        /// Branch or commit to create the tag from, if it does not exist yet.
        pub target: Option<String>,
        pub name: String,
        pub body: String,
        pub draft: bool,
        pub prerelease: bool,
    }
}

/// One page of a listing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "forge/")]
pub struct Page<T> {
    /// May hold fewer items than requested, even when another page follows.
    pub items: Vec<T>,
    /// Cursor of the next page; `None` on the last one.
    pub next: Option<String>,
}

/// A listing read to its end, as far as reason goes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "forge/")]
pub struct Listing<T> {
    pub items: Vec<T>,
    /// There is more on the server: the listing was cut.
    pub truncated: bool,
}

impl<T> Listing<T> {
    /// Changes the items, but not the fact that some are missing.
    pub(crate) fn turn<U>(self, change: impl FnOnce(Vec<T>) -> Vec<U>) -> Listing<U> {
        Listing {
            items: change(self.items),
            truncated: self.truncated,
        }
    }

    pub(crate) fn map<U>(self, change: impl FnMut(T) -> U) -> Listing<U> {
        self.turn(|items| items.into_iter().map(change).collect())
    }

    pub(crate) fn append(&mut self, other: Self) {
        self.items.extend(other.items);
        self.truncated |= other.truncated;
    }
}

impl RepoRef {
    pub fn new(owner: impl Into<String>, name: impl Into<String>) -> Self {
        Self {
            owner: owner.into(),
            name: name.into(),
        }
    }

    pub fn full_name(&self) -> String {
        format!("{}/{}", self.owner, self.name)
    }
}

impl CiState {
    /// The state of a set of checks: the most pressing one wins.
    pub fn aggregate(states: impl IntoIterator<Item = Self>) -> Option<Self> {
        const PRIORITY: [CiState; 9] = [
            CiState::Failure,
            CiState::Running,
            CiState::Pending,
            CiState::Cancelled,
            CiState::Manual,
            CiState::Success,
            CiState::Neutral,
            CiState::Skipped,
            CiState::Unknown,
        ];
        states
            .into_iter()
            .min_by_key(|state| PRIORITY.iter().position(|p| p == state))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aggregates_ci_states() {
        use CiState::*;
        assert_eq!(CiState::aggregate([]), None);
        assert_eq!(CiState::aggregate([Success, Skipped]), Some(Success));
        assert_eq!(
            CiState::aggregate([Success, Running, Failure]),
            Some(Failure)
        );
        assert_eq!(CiState::aggregate([Success, Pending]), Some(Pending));
    }
}
