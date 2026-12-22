//! Wire types shared by GitHub and Gitea/Forgejo, whose APIs have the same shape.

use std::collections::HashMap;

use serde::{Deserialize, Deserializer};

use crate::model::*;

/// Gitea writes `null` for empty lists.
pub(crate) fn nullable<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de> + Default,
{
    Ok(Option::<T>::deserialize(deserializer)?.unwrap_or_default())
}

pub(crate) fn non_empty(value: Option<String>) -> Option<String> {
    value.filter(|v| !v.is_empty())
}

/// `ff0000` or `#ff0000` to `#ff0000`.
pub(crate) fn color(value: Option<String>) -> Option<String> {
    non_empty(value).map(|c| format!("#{}", c.trim_start_matches('#')))
}

#[derive(Deserialize)]
pub(crate) struct RawUser {
    pub id: i64,
    pub login: String,
    #[serde(alias = "full_name")]
    pub name: Option<String>,
    pub avatar_url: Option<String>,
    pub html_url: Option<String>,
}

impl From<RawUser> for User {
    fn from(u: RawUser) -> Self {
        Self {
            // Gitea uses negative ids for its built-in accounts.
            id: u.id.max(0) as u64,
            login: u.login,
            name: non_empty(u.name),
            avatar_url: non_empty(u.avatar_url),
            web_url: non_empty(u.html_url),
        }
    }
}

pub(crate) fn users(raw: Vec<RawUser>) -> Vec<User> {
    raw.into_iter().map(Into::into).collect()
}

#[derive(Deserialize)]
pub(crate) struct RawParent {
    pub full_name: String,
}

#[derive(Deserialize)]
pub(crate) struct RawOrganisation {
    /// GitHub.
    login: Option<String>,
    /// Gitea and Forgejo, whose old versions only know the second one.
    name: Option<String>,
    username: Option<String>,
    full_name: Option<String>,
}

impl RawOrganisation {
    pub fn into_owner(self) -> Option<Owner> {
        Some(Owner {
            login: self.login.or(self.name).or(self.username)?,
            name: non_empty(self.full_name),
        })
    }
}

pub(crate) fn owners(raw: Vec<RawOrganisation>) -> Vec<Owner> {
    raw.into_iter()
        .filter_map(RawOrganisation::into_owner)
        .collect()
}

#[derive(Deserialize)]
pub(crate) struct RawRepo {
    pub id: u64,
    pub name: String,
    pub full_name: String,
    pub owner: RawUser,
    pub description: Option<String>,
    #[serde(default)]
    pub private: bool,
    #[serde(default)]
    pub internal: bool,
    pub visibility: Option<String>,
    #[serde(default)]
    pub fork: bool,
    pub parent: Option<RawParent>,
    #[serde(default)]
    pub archived: bool,
    pub default_branch: Option<String>,
    pub html_url: String,
    pub clone_url: String,
    pub ssh_url: String,
    #[serde(alias = "stars_count", default)]
    pub stargazers_count: u32,
    pub updated_at: Option<String>,
    pub allow_merge_commit: Option<bool>,
    pub allow_merge_commits: Option<bool>,
    pub allow_squash_merge: Option<bool>,
    pub allow_rebase_merge: Option<bool>,
    pub allow_rebase: Option<bool>,
    pub allow_rebase_explicit: Option<bool>,
    pub allow_fast_forward_only_merge: Option<bool>,
}

impl From<RawRepo> for Repository {
    fn from(r: RawRepo) -> Self {
        let visibility = match r.visibility.as_deref() {
            Some("public") => Visibility::Public,
            Some("internal") => Visibility::Internal,
            Some("private") => Visibility::Private,
            _ if r.internal => Visibility::Internal,
            _ if r.private => Visibility::Private,
            _ => Visibility::Public,
        };
        // GitHub's "rebase merge" and Gitea's "rebase" are both a plain rebase;
        // Gitea's "explicit" rebase adds a merge commit.
        let merge_methods = [
            (
                r.allow_merge_commit.or(r.allow_merge_commits),
                MergeMethod::Merge,
            ),
            (r.allow_squash_merge, MergeMethod::Squash),
            (r.allow_rebase_merge.or(r.allow_rebase), MergeMethod::Rebase),
            (r.allow_rebase_explicit, MergeMethod::RebaseMerge),
            (r.allow_fast_forward_only_merge, MergeMethod::FastForward),
        ]
        .into_iter()
        .filter_map(|(allowed, method)| (allowed == Some(true)).then_some(method))
        .collect();
        Self {
            id: r.id,
            repo: RepoRef::new(r.owner.login, r.name),
            full_name: r.full_name,
            description: non_empty(r.description),
            visibility,
            fork: r.fork,
            parent: r.parent.map(|p| p.full_name),
            archived: r.archived,
            default_branch: non_empty(r.default_branch),
            web_url: r.html_url,
            clone_url_https: r.clone_url,
            clone_url_ssh: r.ssh_url,
            stars: r.stargazers_count,
            updated_at: r.updated_at,
            merge_methods,
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct RawLabel {
    #[serde(default)]
    pub id: u64,
    pub name: String,
    pub color: Option<String>,
    pub description: Option<String>,
}

impl From<RawLabel> for Label {
    fn from(l: RawLabel) -> Self {
        Self {
            name: l.name,
            color: color(l.color),
            description: non_empty(l.description),
        }
    }
}

pub(crate) fn labels(raw: Vec<RawLabel>) -> Vec<Label> {
    raw.into_iter().map(Into::into).collect()
}

#[derive(Deserialize)]
pub(crate) struct RawBranch {
    #[serde(rename = "ref")]
    pub name: String,
    pub sha: String,
    pub repo: Option<RawParent>,
}

#[derive(Deserialize)]
pub(crate) struct RawPull {
    pub number: u64,
    pub title: String,
    pub body: Option<String>,
    pub state: String,
    pub merged: Option<bool>,
    pub merged_at: Option<String>,
    pub draft: Option<bool>,
    pub user: Option<RawUser>,
    pub head: RawBranch,
    pub base: RawBranch,
    #[serde(default, deserialize_with = "nullable")]
    pub labels: Vec<RawLabel>,
    #[serde(default, deserialize_with = "nullable")]
    pub assignees: Vec<RawUser>,
    #[serde(default, deserialize_with = "nullable")]
    pub requested_reviewers: Vec<RawUser>,
    pub mergeable: Option<bool>,
    /// Gitea and Forgejo.
    pub merge_base: Option<String>,
    pub html_url: String,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
}

pub(crate) fn pull_ref(number: u64) -> String {
    format!("refs/pull/{number}/head")
}

impl From<RawPull> for PullRequest {
    fn from(p: RawPull) -> Self {
        let merged = p.merged == Some(true) || p.merged_at.is_some();
        let from_fork = p.head.repo.as_ref().map(|r| &r.full_name)
            != p.base.repo.as_ref().map(|r| &r.full_name);
        Self {
            number: p.number,
            title: p.title,
            body: p.body.unwrap_or_default(),
            state: if merged {
                PullRequestState::Merged
            } else if p.state == "open" {
                PullRequestState::Open
            } else {
                PullRequestState::Closed
            },
            draft: p.draft.unwrap_or(false),
            author: p.user.map(Into::into),
            source_branch: Some(p.head.name),
            target_branch: Some(p.base.name),
            head_sha: Some(p.head.sha),
            base_sha: non_empty(p.merge_base).or_else(|| non_empty(Some(p.base.sha))),
            from_fork,
            source_repo: p.head.repo.and_then(|r| {
                let (owner, name) = r.full_name.split_once('/')?;
                Some(RepoRef::new(owner, name))
            }),
            labels: labels(p.labels),
            assignees: users(p.assignees),
            reviewers: users(p.requested_reviewers),
            mergeable: p.mergeable,
            web_url: p.html_url,
            head_ref: pull_ref(p.number),
            created_at: p.created_at,
            updated_at: p.updated_at,
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct RawPullMarker {
    pub merged_at: Option<String>,
    pub draft: Option<bool>,
}

/// An issue, which is also how searches return pull requests.
#[derive(Deserialize)]
pub(crate) struct RawIssue {
    pub number: u64,
    pub title: String,
    pub body: Option<String>,
    pub state: String,
    pub user: Option<RawUser>,
    #[serde(default, deserialize_with = "nullable")]
    pub labels: Vec<RawLabel>,
    #[serde(default, deserialize_with = "nullable")]
    pub assignees: Vec<RawUser>,
    #[serde(default)]
    pub comments: u32,
    pub html_url: String,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
    pub pull_request: Option<RawPullMarker>,
    pub draft: Option<bool>,
}

impl From<RawIssue> for Issue {
    fn from(i: RawIssue) -> Self {
        Self {
            number: i.number,
            title: i.title,
            body: i.body.unwrap_or_default(),
            state: if i.state == "open" {
                IssueState::Open
            } else {
                IssueState::Closed
            },
            author: i.user.map(Into::into),
            labels: labels(i.labels),
            assignees: users(i.assignees),
            comment_count: i.comments,
            web_url: i.html_url,
            created_at: i.created_at,
            updated_at: i.updated_at,
        }
    }
}

/// A search result turned into a pull request without branch information.
pub(crate) fn pull_from_issue(i: RawIssue) -> PullRequest {
    let marker = i.pull_request.as_ref();
    let merged = marker.is_some_and(|m| m.merged_at.is_some());
    let draft = i.draft.or(marker.and_then(|m| m.draft)).unwrap_or(false);
    PullRequest {
        number: i.number,
        title: i.title,
        body: i.body.unwrap_or_default(),
        state: if merged {
            PullRequestState::Merged
        } else if i.state == "open" {
            PullRequestState::Open
        } else {
            PullRequestState::Closed
        },
        draft,
        author: i.user.map(Into::into),
        source_branch: None,
        target_branch: None,
        head_sha: None,
        base_sha: None,
        from_fork: false,
        source_repo: None,
        labels: labels(i.labels),
        assignees: users(i.assignees),
        reviewers: Vec::new(),
        mergeable: None,
        web_url: i.html_url,
        head_ref: pull_ref(i.number),
        created_at: i.created_at,
        updated_at: i.updated_at,
    }
}

#[derive(Deserialize)]
pub(crate) struct RawComment {
    pub id: u64,
    pub user: Option<RawUser>,
    pub body: Option<String>,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
    pub html_url: Option<String>,
    // Diff comments only.
    pub path: Option<String>,
    pub in_reply_to_id: Option<u64>,
    pub line: Option<u32>,
    pub original_line: Option<u32>,
    pub side: Option<String>,
    pub position: Option<u32>,
    pub original_position: Option<u32>,
    pub resolver: Option<serde_json::Value>,
}

impl RawComment {
    pub fn into_comment(self) -> Comment {
        Comment {
            id: self.id,
            author: self.user.map(Into::into),
            body: self.body.unwrap_or_default(),
            created_at: self.created_at,
            updated_at: self.updated_at,
            web_url: self.html_url,
        }
    }
}

/// A general comment, as a thread of its own.
pub(crate) fn general_thread(comment: RawComment) -> ReviewThread {
    ReviewThread {
        id: format!("comment:{}", comment.id),
        resolved: None,
        path: None,
        old_line: None,
        new_line: None,
        comments: vec![comment.into_comment()],
    }
}

/// Orders threads by the date of their first comment.
pub(crate) fn sort_threads(threads: &mut [ReviewThread]) {
    threads.sort_by(|a, b| {
        let date = |t: &ReviewThread| t.comments.first().and_then(|c| c.created_at.clone());
        date(a).cmp(&date(b))
    });
}

/// Groups diff comments into threads, `key` telling which comments belong
/// together. The thread is described by its first comment.
pub(crate) fn group_threads(
    mut comments: Vec<RawComment>,
    key: impl Fn(&RawComment) -> String,
    start: impl Fn(&RawComment) -> ReviewThread,
) -> Vec<ReviewThread> {
    comments.sort_by_key(|c| c.id);
    let mut threads: Vec<ReviewThread> = Vec::new();
    let mut index = HashMap::new();
    for comment in comments {
        let position = *index.entry(key(&comment)).or_insert_with(|| {
            threads.push(start(&comment));
            threads.len() - 1
        });
        let resolved = comment.resolver.as_ref().is_some_and(|r| !r.is_null());
        let thread = &mut threads[position];
        thread.resolved = thread.resolved.map(|r| r || resolved);
        thread.comments.push(comment.into_comment());
    }
    threads
}

#[derive(Deserialize)]
pub(crate) struct RawReview {
    pub id: u64,
    pub user: Option<RawUser>,
    pub state: Option<String>,
    pub body: Option<String>,
    pub submitted_at: Option<String>,
    #[serde(default)]
    pub dismissed: bool,
    #[serde(default)]
    pub comments_count: u32,
}

impl From<RawReview> for Review {
    fn from(r: RawReview) -> Self {
        let state = match r.state.as_deref() {
            _ if r.dismissed => ReviewState::Dismissed,
            Some("APPROVED") => ReviewState::Approved,
            Some("CHANGES_REQUESTED" | "REQUEST_CHANGES") => ReviewState::ChangesRequested,
            Some("DISMISSED") => ReviewState::Dismissed,
            Some("PENDING" | "REQUEST_REVIEW") => ReviewState::Pending,
            _ => ReviewState::Commented,
        };
        Self {
            id: r.id.to_string(),
            author: r.user.map(Into::into),
            state,
            body: r.body.unwrap_or_default(),
            submitted_at: r.submitted_at,
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct RawSignature {
    pub name: Option<String>,
    pub email: Option<String>,
    pub date: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct RawCommitDetail {
    pub message: String,
    pub author: Option<RawSignature>,
}

#[derive(Deserialize)]
pub(crate) struct RawCommit {
    pub sha: String,
    pub commit: RawCommitDetail,
}

impl From<RawCommit> for Commit {
    fn from(c: RawCommit) -> Self {
        let author = c.commit.author;
        let (name, email, date) = author.map_or((None, None, None), |a| (a.name, a.email, a.date));
        Self {
            sha: c.sha,
            message: c.commit.message,
            author_name: name.unwrap_or_default(),
            author_email: non_empty(email),
            date,
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct RawFile {
    pub filename: String,
    pub previous_filename: Option<String>,
    pub status: String,
    #[serde(default)]
    pub additions: u32,
    #[serde(default)]
    pub deletions: u32,
    pub patch: Option<String>,
}

impl From<RawFile> for ChangedFile {
    fn from(f: RawFile) -> Self {
        Self {
            path: f.filename,
            previous_path: non_empty(f.previous_filename),
            status: match f.status.as_str() {
                "added" => ChangeStatus::Added,
                "removed" | "deleted" => ChangeStatus::Removed,
                "renamed" => ChangeStatus::Renamed,
                "copied" => ChangeStatus::Copied,
                _ => ChangeStatus::Modified,
            },
            additions: f.additions,
            deletions: f.deletions,
            patch: f.patch,
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct RawRelease {
    pub tag_name: String,
    pub name: Option<String>,
    pub body: Option<String>,
    #[serde(default)]
    pub draft: bool,
    #[serde(default)]
    pub prerelease: bool,
    pub author: Option<RawUser>,
    pub html_url: Option<String>,
    pub created_at: Option<String>,
    pub published_at: Option<String>,
}

impl From<RawRelease> for Release {
    fn from(r: RawRelease) -> Self {
        Self {
            name: non_empty(r.name).unwrap_or_else(|| r.tag_name.clone()),
            tag_name: r.tag_name,
            body: r.body.unwrap_or_default(),
            draft: r.draft,
            prerelease: r.prerelease,
            author: r.author.map(Into::into),
            web_url: r.html_url,
            created_at: r.created_at,
            published_at: r.published_at,
        }
    }
}

/// A commit status (the "statuses" API).
#[derive(Deserialize)]
pub(crate) struct RawStatus {
    #[serde(alias = "status")]
    pub state: String,
    pub context: String,
    pub description: Option<String>,
    pub target_url: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct RawCombinedStatus {
    #[serde(default, deserialize_with = "nullable")]
    pub statuses: Vec<RawStatus>,
}

impl From<RawStatus> for Check {
    fn from(s: RawStatus) -> Self {
        Self {
            name: s.context,
            state: ci_state(&s.state, None),
            description: non_empty(s.description),
            url: non_empty(s.target_url),
        }
    }
}

/// Maps the status and conclusion words of GitHub Actions, Gitea and Forgejo.
pub(crate) fn ci_state(status: &str, conclusion: Option<&str>) -> CiState {
    let word = match conclusion {
        Some(c) if !c.is_empty() => c,
        _ => status,
    };
    match word {
        "success" => CiState::Success,
        "failure" | "error" | "timed_out" | "startup_failure" => CiState::Failure,
        "cancelled" | "stale" => CiState::Cancelled,
        "skipped" => CiState::Skipped,
        "neutral" | "warning" => CiState::Neutral,
        "action_required" => CiState::Manual,
        "in_progress" | "running" => CiState::Running,
        "queued" | "pending" | "waiting" | "requested" | "blocked" => CiState::Pending,
        _ => CiState::Unknown,
    }
}
