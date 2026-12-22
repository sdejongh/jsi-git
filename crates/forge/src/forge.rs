//! The platform-neutral client interface.

use async_trait::async_trait;

use crate::auth::Credential;
use crate::error::Result;
use crate::model::*;

/// A client bound to one server and one credential.
///
/// `number` is the number shown in the web interface (the `iid` on GitLab).
#[async_trait]
pub trait Forge: Send + Sync + std::fmt::Debug {
    fn kind(&self) -> PlatformKind;
    fn capabilities(&self) -> Capabilities;
    /// Replaces the credential, for instance after a token refresh.
    fn set_credential(&self, credential: Credential);

    /// Validates the credential.
    async fn current_user(&self) -> Result<CurrentUser>;

    async fn list_repositories(&self, query: &RepoQuery) -> Result<Page<Repository>>;
    /// Where the user can create repositories, besides their own space.
    async fn list_owners(&self) -> Result<Listing<Owner>>;
    async fn get_repository(&self, repo: &RepoRef) -> Result<Repository>;
    async fn create_repository(&self, new: &NewRepository) -> Result<Repository>;
    /// Forking is asynchronous on the server: the clone may not be ready yet.
    async fn fork_repository(&self, repo: &RepoRef, options: &ForkOptions) -> Result<Repository>;

    async fn list_pull_requests(
        &self,
        repo: &RepoRef,
        filter: &PullRequestFilter,
    ) -> Result<Page<PullRequest>>;
    async fn get_pull_request(&self, repo: &RepoRef, number: u64) -> Result<PullRequest>;
    async fn create_pull_request(
        &self,
        repo: &RepoRef,
        new: &NewPullRequest,
    ) -> Result<CreatedPullRequest>;
    async fn pull_request_commits(&self, repo: &RepoRef, number: u64) -> Result<Listing<Commit>>;
    async fn pull_request_files(&self, repo: &RepoRef, number: u64)
    -> Result<Listing<ChangedFile>>;
    /// General comments and diff discussions, oldest first.
    async fn pull_request_threads(
        &self,
        repo: &RepoRef,
        number: u64,
    ) -> Result<Listing<ReviewThread>>;
    async fn pull_request_reviews(&self, repo: &RepoRef, number: u64) -> Result<Listing<Review>>;
    async fn comment_pull_request(&self, repo: &RepoRef, number: u64, body: &str) -> Result<()>;
    /// Starts a discussion on a line of the diff.
    async fn comment_on_diff(
        &self,
        repo: &RepoRef,
        number: u64,
        comment: &DiffComment,
    ) -> Result<()>;
    /// `thread_id` comes from [`Forge::pull_request_threads`]. Platforms without
    /// threaded general comments post a new comment instead.
    async fn reply_to_thread(
        &self,
        repo: &RepoRef,
        number: u64,
        thread_id: &str,
        body: &str,
    ) -> Result<()>;
    async fn resolve_thread(
        &self,
        repo: &RepoRef,
        number: u64,
        thread_id: &str,
        resolved: bool,
    ) -> Result<()>;
    async fn submit_review(
        &self,
        repo: &RepoRef,
        number: u64,
        review: &NewReview,
    ) -> Result<ActionOutcome>;
    async fn merge_pull_request(
        &self,
        repo: &RepoRef,
        number: u64,
        options: &MergeOptions,
    ) -> Result<ActionOutcome>;
    /// Closes (`Closed`) or reopens (`Open`).
    async fn set_pull_request_state(
        &self,
        repo: &RepoRef,
        number: u64,
        state: IssueState,
    ) -> Result<()>;
    /// Ref of the server holding the head of a pull request.
    fn pull_request_ref(&self, number: u64) -> String;
    /// Refspec fetching the head of a pull request into the local branch `branch`.
    fn pull_request_refspec(&self, number: u64, branch: &str) -> String {
        format!("{}:refs/heads/{branch}", self.pull_request_ref(number))
    }

    async fn list_issues(&self, repo: &RepoRef, filter: &IssueFilter) -> Result<Page<Issue>>;
    async fn get_issue(&self, repo: &RepoRef, number: u64) -> Result<Issue>;
    async fn create_issue(&self, repo: &RepoRef, new: &NewIssue) -> Result<Issue>;
    async fn issue_comments(&self, repo: &RepoRef, number: u64) -> Result<Listing<Comment>>;
    async fn comment_issue(&self, repo: &RepoRef, number: u64, body: &str) -> Result<()>;
    async fn set_issue_state(&self, repo: &RepoRef, number: u64, state: IssueState) -> Result<()>;

    async fn list_labels(&self, repo: &RepoRef) -> Result<Listing<Label>>;
    /// Replaces the labels of an issue or pull request.
    async fn set_labels(
        &self,
        repo: &RepoRef,
        subject: Subject,
        number: u64,
        labels: &[String],
    ) -> Result<()>;
    async fn list_assignable_users(&self, repo: &RepoRef) -> Result<Listing<User>>;
    /// Replaces the assignees of an issue or pull request.
    async fn set_assignees(
        &self,
        repo: &RepoRef,
        subject: Subject,
        number: u64,
        logins: &[String],
    ) -> Result<()>;

    async fn commit_status(&self, repo: &RepoRef, sha: &str) -> Result<CommitStatus>;
    async fn list_ci_runs(&self, repo: &RepoRef, filter: &RunFilter) -> Result<Page<CiRun>>;
    async fn list_ci_jobs(&self, repo: &RepoRef, run_id: u64) -> Result<Listing<CiJob>>;
    async fn rerun_ci(&self, repo: &RepoRef, target: RerunTarget) -> Result<()>;

    async fn list_releases(&self, repo: &RepoRef, cursor: Option<&str>) -> Result<Page<Release>>;
    async fn create_release(&self, repo: &RepoRef, new: &NewRelease) -> Result<Release>;
}
