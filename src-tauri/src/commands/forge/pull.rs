//! Pull requests, called merge requests on GitLab.

use forge::{
    ActionOutcome, Commit, CreatedPullRequest, DiffComment, IssueState, Listing, MergeOptions,
    NewPullRequest, NewReview, Page, PullRequest, PullRequestFilter, RepoRef, Review, ReviewThread,
};
use git_core::{
    sync::{self, PullRequestRange, PullRequestSource},
    validate::RemoteName,
};

use crate::{
    commands::{State, require_confirmation},
    error::AppResult,
    ids::{OpId, RepoId},
    prompt::binding::Reach,
};

#[tauri::command]
pub async fn forge_pulls(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    filter: PullRequestFilter,
) -> AppResult<Page<PullRequest>> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.list_pull_requests(&repo, &filter).await?)
}

#[tauri::command]
pub async fn forge_pull(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    number: u64,
) -> AppResult<PullRequest> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.get_pull_request(&repo, number).await?)
}

#[tauri::command]
pub async fn forge_pull_commits(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    number: u64,
) -> AppResult<Listing<Commit>> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.pull_request_commits(&repo, number).await?)
}

/// General comments, and discussions on lines.
#[tauri::command]
pub async fn forge_pull_threads(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    number: u64,
) -> AppResult<Listing<ReviewThread>> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.pull_request_threads(&repo, number).await?)
}

#[tauri::command]
pub async fn forge_pull_reviews(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    number: u64,
) -> AppResult<Listing<Review>> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.pull_request_reviews(&repo, number).await?)
}

/// Downloads the commits of a pull request with git, and tells which ones to compare. Runs with
/// the reads: it changes no ref, and the network can be too slow to make a commit wait.
#[tauri::command]
pub async fn forge_fetch_pull(
    state: State<'_>,
    repo_id: RepoId,
    remote: RemoteName,
    source: PullRequestSource,
    op_id: Option<OpId>,
) -> AppResult<PullRequestRange> {
    state
        .read(&repo_id, "forge_fetch_pull")
        .reaching(Reach::Remote(remote.to_string()))
        .op(op_id)
        .run(|git| async move { sync::fetch_pull_request(&git, &remote, &source).await })
        .await
}

#[tauri::command]
pub async fn forge_create_pull(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    new: NewPullRequest,
) -> AppResult<CreatedPullRequest> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.create_pull_request(&repo, &new).await?)
}

#[tauri::command]
pub async fn forge_comment_pull(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    number: u64,
    body: String,
) -> AppResult<()> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.comment_pull_request(&repo, number, &body).await?)
}

/// Starts a discussion on a line.
#[tauri::command]
pub async fn forge_comment_diff(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    number: u64,
    comment: DiffComment,
) -> AppResult<()> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.comment_on_diff(&repo, number, &comment).await?)
}

#[tauri::command]
pub async fn forge_reply(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    number: u64,
    thread_id: String,
    body: String,
) -> AppResult<()> {
    let forge = state.forge(&account_id).await?;
    let reply = forge.reply_to_thread(&repo, number, &thread_id, &body);
    Ok(reply.await?)
}

#[tauri::command]
pub async fn forge_resolve(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    number: u64,
    thread_id: String,
    resolved: bool,
) -> AppResult<()> {
    let forge = state.forge(&account_id).await?;
    let change = forge.resolve_thread(&repo, number, &thread_id, resolved);
    Ok(change.await?)
}

#[tauri::command]
pub async fn forge_review(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    number: u64,
    review: NewReview,
) -> AppResult<ActionOutcome> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.submit_review(&repo, number, &review).await?)
}

#[tauri::command]
pub async fn forge_merge_pull(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    number: u64,
    options: MergeOptions,
    confirmed: Option<bool>,
) -> AppResult<ActionOutcome> {
    require_confirmation(confirmed, "a merge on the platform")?;
    let forge = state.forge(&account_id).await?;
    Ok(forge.merge_pull_request(&repo, number, &options).await?)
}

/// Closes a pull request without merging it, or opens it again.
#[tauri::command]
pub async fn forge_set_pull_state(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    number: u64,
    open: bool,
) -> AppResult<()> {
    let forge = state.forge(&account_id).await?;
    let wanted = if open {
        IssueState::Open
    } else {
        IssueState::Closed
    };
    Ok(forge.set_pull_request_state(&repo, number, wanted).await?)
}
