//! Issues, and the labels and assignees they share with pull requests.

use forge::{
    Comment, Issue, IssueFilter, IssueState, Label, Listing, NewIssue, Page, RepoRef, Subject, User,
};

use crate::{commands::State, error::AppResult};

#[tauri::command]
pub async fn forge_issues(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    filter: IssueFilter,
) -> AppResult<Page<Issue>> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.list_issues(&repo, &filter).await?)
}

#[tauri::command]
pub async fn forge_issue(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    number: u64,
) -> AppResult<Issue> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.get_issue(&repo, number).await?)
}

#[tauri::command]
pub async fn forge_issue_comments(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    number: u64,
) -> AppResult<Listing<Comment>> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.issue_comments(&repo, number).await?)
}

#[tauri::command]
pub async fn forge_create_issue(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    new: NewIssue,
) -> AppResult<Issue> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.create_issue(&repo, &new).await?)
}

#[tauri::command]
pub async fn forge_comment_issue(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    number: u64,
    body: String,
) -> AppResult<()> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.comment_issue(&repo, number, &body).await?)
}

/// Closes an issue, or opens it again.
#[tauri::command]
pub async fn forge_set_issue_state(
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
    Ok(forge.set_issue_state(&repo, number, wanted).await?)
}

#[tauri::command]
pub async fn forge_labels(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
) -> AppResult<Listing<Label>> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.list_labels(&repo).await?)
}

/// Replaces the labels of an issue or a pull request.
#[tauri::command]
pub async fn forge_set_labels(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    subject: Subject,
    number: u64,
    labels: Vec<String>,
) -> AppResult<()> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.set_labels(&repo, subject, number, &labels).await?)
}

#[tauri::command]
pub async fn forge_assignable_users(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
) -> AppResult<Listing<User>> {
    let forge = state.forge(&account_id).await?;
    Ok(forge.list_assignable_users(&repo).await?)
}

/// Replaces the assignees of an issue or a pull request.
#[tauri::command]
pub async fn forge_set_assignees(
    state: State<'_>,
    account_id: String,
    repo: RepoRef,
    subject: Subject,
    number: u64,
    logins: Vec<String>,
) -> AppResult<()> {
    let forge = state.forge(&account_id).await?;
    let change = forge.set_assignees(&repo, subject, number, &logins);
    Ok(change.await?)
}
