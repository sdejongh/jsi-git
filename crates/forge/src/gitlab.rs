//! GitLab, gitlab.com and self-managed (REST API v4).

use async_trait::async_trait;
use reqwest::Method;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use url::Url;

use crate::auth::Credential;
use crate::common::{color, non_empty, nullable};
use crate::error::{ForgeError, Result};
use crate::forge::Forge;
use crate::http::{AuthStyle, Http, check_repo, check_segment};
use crate::model::*;

#[derive(Debug)]
pub(crate) struct GitLab {
    http: Http,
}

#[derive(Deserialize)]
struct RawUser {
    id: u64,
    username: String,
    name: Option<String>,
    avatar_url: Option<String>,
    web_url: Option<String>,
}

impl From<RawUser> for User {
    fn from(u: RawUser) -> Self {
        Self {
            id: u.id,
            login: u.username,
            name: non_empty(u.name),
            avatar_url: non_empty(u.avatar_url),
            web_url: non_empty(u.web_url),
        }
    }
}

fn users(raw: Vec<RawUser>) -> Vec<User> {
    raw.into_iter().map(Into::into).collect()
}

#[derive(Deserialize)]
struct Id {
    id: u64,
}

#[derive(Deserialize)]
struct Namespace {
    full_path: String,
}

#[derive(Deserialize)]
struct Group {
    full_path: String,
    full_name: String,
}

#[derive(Deserialize)]
struct ParentProject {
    path_with_namespace: String,
}

#[derive(Deserialize)]
struct Project {
    id: u64,
    path: String,
    path_with_namespace: String,
    namespace: Namespace,
    description: Option<String>,
    visibility: Option<String>,
    forked_from_project: Option<ParentProject>,
    #[serde(default)]
    archived: bool,
    default_branch: Option<String>,
    web_url: String,
    http_url_to_repo: String,
    ssh_url_to_repo: String,
    #[serde(default)]
    star_count: u32,
    last_activity_at: Option<String>,
    squash_option: Option<String>,
}

impl From<Project> for Repository {
    fn from(p: Project) -> Self {
        let merge_methods = match p.squash_option.as_deref() {
            Some("always") => vec![MergeMethod::Squash],
            Some("never") => vec![MergeMethod::Merge],
            Some(_) => vec![MergeMethod::Merge, MergeMethod::Squash],
            None => Vec::new(),
        };
        Self {
            id: p.id,
            repo: RepoRef::new(p.namespace.full_path, p.path),
            full_name: p.path_with_namespace,
            description: non_empty(p.description),
            visibility: match p.visibility.as_deref() {
                Some("public") => Visibility::Public,
                Some("internal") => Visibility::Internal,
                _ => Visibility::Private,
            },
            fork: p.forked_from_project.is_some(),
            parent: p.forked_from_project.map(|f| f.path_with_namespace),
            archived: p.archived,
            default_branch: non_empty(p.default_branch),
            web_url: p.web_url,
            clone_url_https: p.http_url_to_repo,
            clone_url_ssh: p.ssh_url_to_repo,
            stars: p.star_count,
            updated_at: p.last_activity_at,
            merge_methods,
        }
    }
}

/// Label names, or objects when `with_labels_details` is honoured.
#[derive(Deserialize)]
#[serde(untagged)]
enum RawLabel {
    Name(String),
    Detailed {
        name: String,
        color: Option<String>,
        description: Option<String>,
    },
}

impl From<RawLabel> for Label {
    fn from(label: RawLabel) -> Self {
        match label {
            RawLabel::Name(name) => Self {
                name,
                color: None,
                description: None,
            },
            RawLabel::Detailed {
                name,
                color: hex,
                description,
            } => Self {
                name,
                color: color(hex),
                description: non_empty(description),
            },
        }
    }
}

fn labels(raw: Vec<RawLabel>) -> Vec<Label> {
    raw.into_iter().map(Into::into).collect()
}

#[derive(Deserialize)]
struct DiffRefs {
    base_sha: String,
    head_sha: String,
    start_sha: String,
}

#[derive(Deserialize)]
struct MergeRequest {
    iid: u64,
    title: String,
    description: Option<String>,
    state: String,
    #[serde(default)]
    draft: bool,
    author: Option<RawUser>,
    source_branch: String,
    target_branch: String,
    source_project_id: Option<u64>,
    target_project_id: Option<u64>,
    sha: Option<String>,
    #[serde(default, deserialize_with = "nullable")]
    labels: Vec<RawLabel>,
    #[serde(default, deserialize_with = "nullable")]
    assignees: Vec<RawUser>,
    #[serde(default, deserialize_with = "nullable")]
    reviewers: Vec<RawUser>,
    merge_status: Option<String>,
    web_url: String,
    created_at: Option<String>,
    updated_at: Option<String>,
    diff_refs: Option<DiffRefs>,
}

fn mr_ref(number: u64) -> String {
    format!("refs/merge-requests/{number}/head")
}

impl From<MergeRequest> for PullRequest {
    fn from(m: MergeRequest) -> Self {
        Self {
            number: m.iid,
            title: m.title,
            body: m.description.unwrap_or_default(),
            state: match m.state.as_str() {
                "merged" => PullRequestState::Merged,
                "closed" => PullRequestState::Closed,
                // "locked" is the transient state while merging.
                _ => PullRequestState::Open,
            },
            draft: m.draft,
            author: m.author.map(Into::into),
            source_branch: Some(m.source_branch),
            target_branch: Some(m.target_branch),
            head_sha: m.sha,
            base_sha: m.diff_refs.map(|refs| refs.base_sha),
            from_fork: m.source_project_id != m.target_project_id,
            source_repo: None,
            labels: labels(m.labels),
            assignees: users(m.assignees),
            reviewers: users(m.reviewers),
            mergeable: match m.merge_status.as_deref() {
                Some("can_be_merged") => Some(true),
                Some("cannot_be_merged") => Some(false),
                _ => None,
            },
            web_url: m.web_url,
            head_ref: mr_ref(m.iid),
            created_at: m.created_at,
            updated_at: m.updated_at,
        }
    }
}

#[derive(Deserialize)]
struct RawIssue {
    iid: u64,
    title: String,
    description: Option<String>,
    state: String,
    author: Option<RawUser>,
    #[serde(default, deserialize_with = "nullable")]
    labels: Vec<RawLabel>,
    #[serde(default, deserialize_with = "nullable")]
    assignees: Vec<RawUser>,
    #[serde(default)]
    user_notes_count: u32,
    web_url: String,
    created_at: Option<String>,
    updated_at: Option<String>,
}

impl From<RawIssue> for Issue {
    fn from(i: RawIssue) -> Self {
        Self {
            number: i.iid,
            title: i.title,
            body: i.description.unwrap_or_default(),
            state: if i.state == "closed" {
                IssueState::Closed
            } else {
                IssueState::Open
            },
            author: i.author.map(Into::into),
            labels: labels(i.labels),
            assignees: users(i.assignees),
            comment_count: i.user_notes_count,
            web_url: i.web_url,
            created_at: i.created_at,
            updated_at: i.updated_at,
        }
    }
}

#[derive(Deserialize)]
struct Position {
    old_path: Option<String>,
    new_path: Option<String>,
    old_line: Option<u32>,
    new_line: Option<u32>,
}

#[derive(Deserialize)]
struct Note {
    id: u64,
    body: String,
    author: Option<RawUser>,
    created_at: Option<String>,
    updated_at: Option<String>,
    #[serde(default)]
    system: bool,
    #[serde(default)]
    resolvable: bool,
    #[serde(default)]
    resolved: bool,
    position: Option<Position>,
}

impl From<Note> for Comment {
    fn from(n: Note) -> Self {
        Self {
            id: n.id,
            author: n.author.map(Into::into),
            body: n.body,
            created_at: n.created_at,
            updated_at: n.updated_at,
            web_url: None,
        }
    }
}

#[derive(Deserialize)]
struct Discussion {
    id: String,
    notes: Vec<Note>,
}

#[derive(Deserialize)]
struct RawCommit {
    id: String,
    message: String,
    author_name: Option<String>,
    author_email: Option<String>,
    authored_date: Option<String>,
}

#[derive(Deserialize)]
struct Diff {
    old_path: String,
    new_path: String,
    #[serde(default)]
    diff: String,
    #[serde(default)]
    new_file: bool,
    #[serde(default)]
    renamed_file: bool,
    #[serde(default)]
    deleted_file: bool,
}

impl From<Diff> for ChangedFile {
    fn from(d: Diff) -> Self {
        let count = |sign: char| d.diff.lines().filter(|l| l.starts_with(sign)).count() as u32;
        // The diff starts at the first hunk: it has no `---`/`+++` header lines.
        let (additions, deletions) = (count('+'), count('-'));
        Self {
            previous_path: d.renamed_file.then_some(d.old_path),
            path: d.new_path,
            status: if d.new_file {
                ChangeStatus::Added
            } else if d.deleted_file {
                ChangeStatus::Removed
            } else if d.renamed_file {
                ChangeStatus::Renamed
            } else {
                ChangeStatus::Modified
            },
            additions,
            deletions,
            patch: non_empty(Some(d.diff)),
        }
    }
}

#[derive(Deserialize)]
struct Reviewer {
    user: RawUser,
    state: String,
    created_at: Option<String>,
}

#[derive(Deserialize)]
struct Approver {
    user: RawUser,
}

#[derive(Deserialize)]
struct Approvals {
    #[serde(default, deserialize_with = "nullable")]
    approved_by: Vec<Approver>,
}

#[derive(Deserialize)]
struct Status {
    name: String,
    status: String,
    description: Option<String>,
    target_url: Option<String>,
    #[serde(default)]
    allow_failure: bool,
}

#[derive(Deserialize)]
struct Pipeline {
    id: u64,
    name: Option<String>,
    status: String,
    #[serde(rename = "ref")]
    branch: Option<String>,
    sha: String,
    source: Option<String>,
    web_url: Option<String>,
    created_at: Option<String>,
    updated_at: Option<String>,
}

#[derive(Deserialize)]
struct Job {
    id: u64,
    name: String,
    stage: Option<String>,
    status: String,
    #[serde(default)]
    allow_failure: bool,
    web_url: Option<String>,
    started_at: Option<String>,
    finished_at: Option<String>,
}

#[derive(Deserialize)]
struct Links {
    #[serde(rename = "self")]
    page: Option<String>,
}

#[derive(Deserialize)]
struct RawRelease {
    tag_name: String,
    name: Option<String>,
    description: Option<String>,
    author: Option<RawUser>,
    #[serde(rename = "_links")]
    links: Option<Links>,
    created_at: Option<String>,
    released_at: Option<String>,
}

impl From<RawRelease> for Release {
    fn from(r: RawRelease) -> Self {
        Self {
            name: non_empty(r.name).unwrap_or_else(|| r.tag_name.clone()),
            tag_name: r.tag_name,
            body: r.description.unwrap_or_default(),
            draft: false,
            prerelease: false,
            author: r.author.map(Into::into),
            web_url: r.links.and_then(|l| l.page),
            created_at: r.created_at,
            published_at: r.released_at,
        }
    }
}

#[derive(Deserialize)]
struct TokenInfo {
    scopes: Vec<String>,
}

fn ci_state(status: &str, allow_failure: bool) -> CiState {
    match status {
        "success" => CiState::Success,
        "failed" if allow_failure => CiState::Neutral,
        "failed" => CiState::Failure,
        "running" | "canceling" => CiState::Running,
        "created"
        | "waiting_for_resource"
        | "waiting_for_callback"
        | "preparing"
        | "pending"
        | "scheduled" => CiState::Pending,
        "canceled" => CiState::Cancelled,
        "skipped" => CiState::Skipped,
        "manual" => CiState::Manual,
        _ => CiState::Unknown,
    }
}

fn state_event(state: IssueState) -> Value {
    json!({ "state_event": match state {
        IssueState::Open => "reopen",
        IssueState::Closed => "close",
    } })
}

fn collection(subject: Subject) -> &'static str {
    match subject {
        Subject::Issue => "issues",
        Subject::PullRequest => "merge_requests",
    }
}

/// Labels are sent as a comma-separated string.
fn label_list(names: &[String]) -> Result<String> {
    if names.iter().any(|n| n.contains(',')) {
        return Err(ForgeError::validation("label names cannot contain a comma"));
    }
    Ok(names.join(","))
}

/// GitLab answers 401 to a valid token whose user may not approve or merge.
fn not_allowed(error: ForgeError) -> ForgeError {
    match error {
        ForgeError::Unauthorized { message } => ForgeError::Forbidden {
            message,
            required_scopes: Vec::new(),
        },
        other => other,
    }
}

impl GitLab {
    pub fn new(api: Url, credential: Credential) -> Result<Self> {
        let style = AuthStyle::PrivateToken;
        Ok(Self {
            http: Http::new(api, style, Vec::new(), "per_page", credential)?,
        })
    }

    /// `/projects/{url-encoded path}/...`
    fn project_url(&self, repo: &RepoRef, rest: &[&str]) -> Result<Url> {
        check_repo(&repo.owner, &repo.name)?;
        let path = repo.full_name();
        let mut segments = vec!["projects", &path];
        segments.extend(rest);
        Ok(self.http.url(&segments))
    }

    fn mr_url(&self, repo: &RepoRef, number: u64, rest: &[&str]) -> Result<Url> {
        let number = number.to_string();
        let mut segments = vec!["merge_requests", &number];
        segments.extend(rest);
        self.project_url(repo, &segments)
    }

    async fn merge_request(&self, repo: &RepoRef, number: u64) -> Result<MergeRequest> {
        self.http.get(self.mr_url(repo, number, &[])?).await
    }

    async fn user_ids(&self, logins: &[String]) -> Result<Vec<u64>> {
        let mut ids = Vec::with_capacity(logins.len());
        for login in logins {
            let url = self.http.url_with(&["users"], &[("username", login)]);
            let found: Vec<Id> = self.http.get(url).await?;
            let user = found
                .first()
                .ok_or_else(|| ForgeError::validation(format!("unknown user: {login}")))?;
            ids.push(user.id);
        }
        Ok(ids)
    }

    async fn note(&self, url: Url, body: &str) -> Result<()> {
        self.http
            .execute(Method::POST, url, Some(&json!({ "body": body })))
            .await
    }

    async fn diff_discussion(
        &self,
        repo: &RepoRef,
        number: u64,
        refs: &DiffRefs,
        comment: &DiffComment,
    ) -> Result<()> {
        if comment.new_line.is_none() && comment.old_line.is_none() {
            return Err(ForgeError::validation("a diff comment needs a line"));
        }
        let mut position = json!({
            "position_type": "text",
            "base_sha": refs.base_sha,
            "head_sha": refs.head_sha,
            "start_sha": refs.start_sha,
            "new_path": comment.path,
            "old_path": comment.old_path.as_ref().unwrap_or(&comment.path),
        });
        if let Some(line) = comment.new_line {
            position["new_line"] = json!(line);
        }
        if let Some(line) = comment.old_line {
            position["old_line"] = json!(line);
        }
        let url = self.mr_url(repo, number, &["discussions"])?;
        let body = json!({ "body": comment.body, "position": position });
        self.http.execute(Method::POST, url, Some(&body)).await
    }

    async fn diff_refs(&self, repo: &RepoRef, number: u64) -> Result<DiffRefs> {
        self.merge_request(repo, number)
            .await?
            .diff_refs
            .ok_or_else(|| ForgeError::Conflict {
                message: "the merge request has no diff yet".into(),
            })
    }
}

#[async_trait]
impl Forge for GitLab {
    fn kind(&self) -> PlatformKind {
        PlatformKind::GitLab
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities {
            draft_pull_requests: true,
            reviewers: true,
            request_changes: true,
            resolve_threads: true,
            merge_methods: vec![MergeMethod::Merge, MergeMethod::Squash],
            delete_branch_on_merge: true,
            internal_visibility: true,
            fork_with_name: true,
            rerun_run: true,
            rerun_failed_jobs: true,
            rerun_job: true,
            draft_releases: false,
            prereleases: false,
            scope_detection: true,
        }
    }

    fn set_credential(&self, credential: Credential) {
        self.http.set_credential(credential);
    }

    async fn current_user(&self) -> Result<CurrentUser> {
        let user: RawUser = self.http.get(self.http.url(&["user"])).await?;
        let url = self.http.url(&["personal_access_tokens", "self"]);
        let scopes = match self.http.get::<TokenInfo>(url).await {
            Ok(info) => Some(info.scopes),
            // Older servers and other kinds of token.
            Err(
                ForgeError::NotFound { .. }
                | ForgeError::Forbidden { .. }
                | ForgeError::Unauthorized { .. },
            ) => None,
            Err(error) => return Err(error),
        };
        let missing_scopes = match &scopes {
            Some(scopes) if !scopes.iter().any(|s| s == "api") => vec!["api".to_owned()],
            _ => Vec::new(),
        };
        Ok(CurrentUser {
            user: user.into(),
            scopes,
            missing_scopes,
        })
    }

    async fn list_repositories(&self, query: &RepoQuery) -> Result<Page<Repository>> {
        let mut url = self
            .http
            .url_with(&["projects"], &[("order_by", "last_activity_at")]);
        if query.scope == RepoScope::Mine {
            url.query_pairs_mut().append_pair("membership", "true");
        }
        if let Some(search) = query.search.as_deref().filter(|s| !s.trim().is_empty()) {
            url.query_pairs_mut().append_pair("search", search.trim());
        }
        self.http
            .page(
                url,
                query.cursor.as_deref(),
                query.per_page,
                |p: Project| p.into(),
            )
            .await
    }

    async fn list_owners(&self) -> Result<Listing<Owner>> {
        // 40 is Maintainer: below, most groups do not let a user create projects.
        let url = self
            .http
            .url_with(&["groups"], &[("min_access_level", "40")]);
        let raw: Listing<Group> = self.http.all(url).await?;
        Ok(raw.map(|g| Owner {
            login: g.full_path,
            name: non_empty(Some(g.full_name)),
        }))
    }

    async fn get_repository(&self, repo: &RepoRef) -> Result<Repository> {
        let project: Project = self.http.get(self.project_url(repo, &[])?).await?;
        Ok(project.into())
    }

    async fn create_repository(&self, new: &NewRepository) -> Result<Repository> {
        let mut body = json!({
            "name": new.name,
            "description": new.description,
            "visibility": new.visibility,
            "initialize_with_readme": new.auto_init,
        });
        if let Some(owner) = &new.owner {
            check_segment(owner)?;
            let namespace: Id = self.http.get(self.http.url(&["namespaces", owner])).await?;
            body["namespace_id"] = json!(namespace.id);
        }
        let url = self.http.url(&["projects"]);
        let project: Project = self.http.request(Method::POST, url, &body).await?;
        Ok(project.into())
    }

    async fn fork_repository(&self, repo: &RepoRef, options: &ForkOptions) -> Result<Repository> {
        let mut body = Map::new();
        if let Some(owner) = &options.owner {
            body.insert("namespace_path".into(), json!(owner));
        }
        if let Some(name) = &options.name {
            body.insert("name".into(), json!(name));
            body.insert("path".into(), json!(name));
        }
        let url = self.project_url(repo, &["fork"])?;
        let project: Project = self
            .http
            .request(Method::POST, url, &Value::Object(body))
            .await?;
        Ok(project.into())
    }

    async fn list_pull_requests(
        &self,
        repo: &RepoRef,
        filter: &PullRequestFilter,
    ) -> Result<Page<PullRequest>> {
        let state = match filter.state {
            PullRequestStateFilter::Open => "opened",
            PullRequestStateFilter::Closed => "closed",
            PullRequestStateFilter::Merged => "merged",
            PullRequestStateFilter::All => "all",
        };
        let mut url = self.project_url(repo, &["merge_requests"])?;
        {
            let mut query = url.query_pairs_mut();
            query.append_pair("state", state);
            query.append_pair("order_by", "updated_at");
            query.append_pair("with_labels_details", "true");
            if let Some(search) = filter.search.as_deref().filter(|s| !s.trim().is_empty()) {
                query.append_pair("search", search.trim());
            }
            if !filter.labels.is_empty() {
                query.append_pair("labels", &label_list(&filter.labels)?);
            }
            if let Some(author) = &filter.author {
                query.append_pair("author_username", author);
            }
            if let Some(branch) = &filter.target_branch {
                query.append_pair("target_branch", branch);
            }
        }
        self.http
            .page(
                url,
                filter.cursor.as_deref(),
                filter.per_page,
                |m: MergeRequest| m.into(),
            )
            .await
    }

    async fn get_pull_request(&self, repo: &RepoRef, number: u64) -> Result<PullRequest> {
        Ok(self.merge_request(repo, number).await?.into())
    }

    async fn create_pull_request(
        &self,
        repo: &RepoRef,
        new: &NewPullRequest,
    ) -> Result<CreatedPullRequest> {
        let title = if new.draft {
            format!("Draft: {}", new.title)
        } else {
            new.title.clone()
        };
        let mut body = json!({
            "title": title,
            "description": new.body,
            "source_branch": new.source_branch,
            "target_branch": new.target_branch,
            "labels": label_list(&new.labels)?,
        });
        if !new.reviewers.is_empty() {
            body["reviewer_ids"] = json!(self.user_ids(&new.reviewers).await?);
        }
        // A merge request from a fork is created on the fork.
        let source = match &new.source_repo {
            Some(source) => {
                let target: Id = self.http.get(self.project_url(repo, &[])?).await?;
                body["target_project_id"] = json!(target.id);
                source
            }
            None => repo,
        };
        let url = self.project_url(source, &["merge_requests"])?;
        let created: MergeRequest = self.http.request(Method::POST, url, &body).await?;
        Ok(CreatedPullRequest {
            pull_request: created.into(),
            warnings: Vec::new(),
        })
    }

    async fn pull_request_commits(&self, repo: &RepoRef, number: u64) -> Result<Listing<Commit>> {
        let url = self.mr_url(repo, number, &["commits"])?;
        let raw: Listing<RawCommit> = self.http.all(url).await?;
        Ok(raw.map(|c| Commit {
            sha: c.id,
            message: c.message,
            author_name: c.author_name.unwrap_or_default(),
            author_email: non_empty(c.author_email),
            date: c.authored_date,
        }))
    }

    async fn pull_request_files(
        &self,
        repo: &RepoRef,
        number: u64,
    ) -> Result<Listing<ChangedFile>> {
        let url = self.mr_url(repo, number, &["diffs"])?;
        let raw: Listing<Diff> = self.http.all(url).await?;
        Ok(raw.map(Into::into))
    }

    async fn pull_request_threads(
        &self,
        repo: &RepoRef,
        number: u64,
    ) -> Result<Listing<ReviewThread>> {
        let url = self.mr_url(repo, number, &["discussions"])?;
        let raw: Listing<Discussion> = self.http.all(url).await?;
        Ok(raw.turn(|raw| {
            raw.into_iter()
                .filter_map(|mut discussion| {
                    discussion.notes.retain(|n| !n.system);
                    let first = discussion.notes.first()?;
                    let resolved = first
                        .resolvable
                        .then(|| discussion.notes.iter().all(|n| !n.resolvable || n.resolved));
                    let position = first.position.as_ref();
                    Some(ReviewThread {
                        resolved,
                        path: position.and_then(|p| p.new_path.clone().or(p.old_path.clone())),
                        old_line: position.and_then(|p| p.old_line),
                        new_line: position.and_then(|p| p.new_line),
                        id: discussion.id,
                        comments: discussion.notes.into_iter().map(Into::into).collect(),
                    })
                })
                .collect()
        }))
    }

    async fn pull_request_reviews(&self, repo: &RepoRef, number: u64) -> Result<Listing<Review>> {
        let url = self.mr_url(repo, number, &["reviewers"])?;
        let reviewers: Listing<Reviewer> = self.http.all(url).await?;
        let mut listing = reviewers.map(|r| Review {
            id: r.user.id.to_string(),
            state: match r.state.as_str() {
                "approved" => ReviewState::Approved,
                "requested_changes" => ReviewState::ChangesRequested,
                "reviewed" => ReviewState::Commented,
                "unapproved" => ReviewState::Dismissed,
                _ => ReviewState::Pending,
            },
            author: Some(r.user.into()),
            body: String::new(),
            submitted_at: r.created_at,
        });
        let reviews = &mut listing.items;
        // Anyone may approve, including users who were not asked to review.
        let url = self.mr_url(repo, number, &["approvals"])?;
        match self.http.get::<Approvals>(url).await {
            Ok(approvals) => {
                for approver in approvals.approved_by {
                    let id = approver.user.id.to_string();
                    match reviews.iter_mut().find(|r| r.id == id) {
                        Some(review) => review.state = ReviewState::Approved,
                        None => reviews.push(Review {
                            id,
                            author: Some(approver.user.into()),
                            state: ReviewState::Approved,
                            body: String::new(),
                            submitted_at: None,
                        }),
                    }
                }
            }
            Err(ForgeError::NotFound { .. } | ForgeError::Forbidden { .. }) => {}
            Err(error) => return Err(error),
        }
        Ok(listing)
    }

    async fn comment_pull_request(&self, repo: &RepoRef, number: u64, body: &str) -> Result<()> {
        self.note(self.mr_url(repo, number, &["notes"])?, body)
            .await
    }

    async fn comment_on_diff(
        &self,
        repo: &RepoRef,
        number: u64,
        comment: &DiffComment,
    ) -> Result<()> {
        let refs = self.diff_refs(repo, number).await?;
        self.diff_discussion(repo, number, &refs, comment).await
    }

    async fn reply_to_thread(
        &self,
        repo: &RepoRef,
        number: u64,
        thread_id: &str,
        body: &str,
    ) -> Result<()> {
        check_segment(thread_id)?;
        let url = self.mr_url(repo, number, &["discussions", thread_id, "notes"])?;
        self.note(url, body).await
    }

    async fn resolve_thread(
        &self,
        repo: &RepoRef,
        number: u64,
        thread_id: &str,
        resolved: bool,
    ) -> Result<()> {
        check_segment(thread_id)?;
        let url = self.mr_url(repo, number, &["discussions", thread_id])?;
        let body = json!({ "resolved": resolved });
        self.http.execute(Method::PUT, url, Some(&body)).await
    }

    async fn submit_review(
        &self,
        repo: &RepoRef,
        number: u64,
        review: &NewReview,
    ) -> Result<ActionOutcome> {
        let mut outcome = ActionOutcome::default();
        let has_body = !review.body.trim().is_empty();
        // A review is several requests here. The verdict goes first: if it is
        // refused, nothing has been posted.
        let mut posted = false;
        match review.verdict {
            ReviewVerdict::Approve => {
                let body = match &review.commit_sha {
                    Some(sha) => json!({ "sha": sha }),
                    None => json!({}),
                };
                let url = self.mr_url(repo, number, &["approve"])?;
                self.http
                    .execute(Method::POST, url, Some(&body))
                    .await
                    .map_err(not_allowed)?;
                posted = true;
                if has_body
                    && let Err(error) = self.comment_pull_request(repo, number, &review.body).await
                {
                    outcome.warnings.push(error);
                }
            }
            ReviewVerdict::RequestChanges => {
                // An empty `ids` leaves the user's pending draft notes alone.
                let mut body = json!({ "ids": [], "reviewer_state": "requested_changes" });
                if has_body {
                    body["note"] = json!(review.body);
                }
                let url = self.mr_url(repo, number, &["draft_notes", "bulk_publish"])?;
                self.http.execute(Method::POST, url, Some(&body)).await?;
                posted = true;
            }
            ReviewVerdict::Comment => {
                if has_body {
                    self.comment_pull_request(repo, number, &review.body)
                        .await?;
                    posted = true;
                }
            }
        }
        if !review.comments.is_empty() {
            let refs = self.diff_refs(repo, number).await?;
            for comment in &review.comments {
                match self.diff_discussion(repo, number, &refs, comment).await {
                    Ok(()) => posted = true,
                    Err(error) if posted => outcome.warnings.push(error),
                    Err(error) => return Err(error),
                }
            }
        }
        Ok(outcome)
    }

    async fn merge_pull_request(
        &self,
        repo: &RepoRef,
        number: u64,
        options: &MergeOptions,
    ) -> Result<ActionOutcome> {
        let squash = match options.method {
            MergeMethod::Merge => false,
            MergeMethod::Squash => true,
            _ => {
                return Err(ForgeError::unsupported(
                    "this merge method is a project setting on GitLab",
                ));
            }
        };
        let mut body = json!({
            "squash": squash,
            "should_remove_source_branch": options.delete_branch,
        });
        let message = match (&options.commit_title, &options.commit_message) {
            (Some(title), Some(message)) => Some(format!("{title}\n\n{message}")),
            (title, message) => title.clone().or_else(|| message.clone()),
        };
        if let Some(message) = message {
            let key = if squash {
                "squash_commit_message"
            } else {
                "merge_commit_message"
            };
            body[key] = json!(message);
        }
        if let Some(sha) = &options.expected_head_sha {
            body["sha"] = json!(sha);
        }
        let url = self.mr_url(repo, number, &["merge"])?;
        self.http
            .execute(Method::PUT, url, Some(&body))
            .await
            .map_err(not_allowed)?;
        Ok(ActionOutcome::default())
    }

    async fn set_pull_request_state(
        &self,
        repo: &RepoRef,
        number: u64,
        state: IssueState,
    ) -> Result<()> {
        let url = self.mr_url(repo, number, &[])?;
        self.http
            .execute(Method::PUT, url, Some(&state_event(state)))
            .await
    }

    fn pull_request_ref(&self, number: u64) -> String {
        mr_ref(number)
    }

    async fn list_issues(&self, repo: &RepoRef, filter: &IssueFilter) -> Result<Page<Issue>> {
        let state = match filter.state {
            IssueStateFilter::Open => "opened",
            IssueStateFilter::Closed => "closed",
            IssueStateFilter::All => "all",
        };
        let mut url = self.project_url(repo, &["issues"])?;
        {
            let mut query = url.query_pairs_mut();
            query.append_pair("state", state);
            query.append_pair("with_labels_details", "true");
            if let Some(search) = filter.search.as_deref().filter(|s| !s.trim().is_empty()) {
                query.append_pair("search", search.trim());
            }
            if !filter.labels.is_empty() {
                query.append_pair("labels", &label_list(&filter.labels)?);
            }
            if let Some(author) = &filter.author {
                query.append_pair("author_username", author);
            }
            if let Some(assignee) = &filter.assignee {
                query.append_pair("assignee_username", assignee);
            }
        }
        self.http
            .page(
                url,
                filter.cursor.as_deref(),
                filter.per_page,
                |i: RawIssue| i.into(),
            )
            .await
    }

    async fn get_issue(&self, repo: &RepoRef, number: u64) -> Result<Issue> {
        let url = self.project_url(repo, &["issues", &number.to_string()])?;
        let raw: RawIssue = self.http.get(url).await?;
        Ok(raw.into())
    }

    async fn create_issue(&self, repo: &RepoRef, new: &NewIssue) -> Result<Issue> {
        let mut body = json!({
            "title": new.title,
            "description": new.body,
            "labels": label_list(&new.labels)?,
        });
        if !new.assignees.is_empty() {
            body["assignee_ids"] = json!(self.user_ids(&new.assignees).await?);
        }
        let url = self.project_url(repo, &["issues"])?;
        let raw: RawIssue = self.http.request(Method::POST, url, &body).await?;
        Ok(raw.into())
    }

    async fn issue_comments(&self, repo: &RepoRef, number: u64) -> Result<Listing<Comment>> {
        let mut url = self.project_url(repo, &["issues", &number.to_string(), "notes"])?;
        url.query_pairs_mut()
            .append_pair("sort", "asc")
            .append_pair("order_by", "created_at");
        let notes: Listing<Note> = self.http.all(url).await?;
        Ok(notes.turn(|notes| {
            notes
                .into_iter()
                .filter(|n| !n.system)
                .map(Into::into)
                .collect()
        }))
    }

    async fn comment_issue(&self, repo: &RepoRef, number: u64, body: &str) -> Result<()> {
        let url = self.project_url(repo, &["issues", &number.to_string(), "notes"])?;
        self.note(url, body).await
    }

    async fn set_issue_state(&self, repo: &RepoRef, number: u64, state: IssueState) -> Result<()> {
        let url = self.project_url(repo, &["issues", &number.to_string()])?;
        self.http
            .execute(Method::PUT, url, Some(&state_event(state)))
            .await
    }

    async fn list_labels(&self, repo: &RepoRef) -> Result<Listing<Label>> {
        let url = self.project_url(repo, &["labels"])?;
        Ok(self.http.all(url).await?.turn(labels))
    }

    async fn set_labels(
        &self,
        repo: &RepoRef,
        subject: Subject,
        number: u64,
        names: &[String],
    ) -> Result<()> {
        let url = self.project_url(repo, &[collection(subject), &number.to_string()])?;
        let body = json!({ "labels": label_list(names)? });
        self.http.execute(Method::PUT, url, Some(&body)).await
    }

    async fn list_assignable_users(&self, repo: &RepoRef) -> Result<Listing<User>> {
        let raw: Listing<RawUser> = self.http.all(self.project_url(repo, &["users"])?).await?;
        Ok(raw.turn(users))
    }

    async fn set_assignees(
        &self,
        repo: &RepoRef,
        subject: Subject,
        number: u64,
        logins: &[String],
    ) -> Result<()> {
        // `0` unassigns everyone.
        let ids = if logins.is_empty() {
            vec![0]
        } else {
            self.user_ids(logins).await?
        };
        let url = self.project_url(repo, &[collection(subject), &number.to_string()])?;
        let body = json!({ "assignee_ids": ids });
        self.http.execute(Method::PUT, url, Some(&body)).await
    }

    async fn commit_status(&self, repo: &RepoRef, sha: &str) -> Result<CommitStatus> {
        check_segment(sha)?;
        let url = self.project_url(repo, &["repository", "commits", sha, "statuses"])?;
        let statuses: Listing<Status> = self.http.all(url).await?;
        let checks: Vec<Check> = statuses
            .items
            .into_iter()
            .map(|s| Check {
                state: ci_state(&s.status, s.allow_failure),
                name: s.name,
                description: non_empty(s.description),
                url: non_empty(s.target_url),
            })
            .collect();
        Ok(CommitStatus {
            state: CiState::aggregate(checks.iter().map(|c| c.state)),
            checks,
        })
    }

    async fn list_ci_runs(&self, repo: &RepoRef, filter: &RunFilter) -> Result<Page<CiRun>> {
        let mut url = self.project_url(repo, &["pipelines"])?;
        if let Some(branch) = &filter.branch {
            url.query_pairs_mut().append_pair("ref", branch);
        }
        if let Some(sha) = &filter.sha {
            url.query_pairs_mut().append_pair("sha", sha);
        }
        self.http
            .page(
                url,
                filter.cursor.as_deref(),
                filter.per_page,
                |p: Pipeline| CiRun {
                    id: p.id,
                    name: non_empty(p.name).unwrap_or_else(|| format!("Pipeline #{}", p.id)),
                    state: ci_state(&p.status, false),
                    branch: p.branch,
                    sha: p.sha,
                    event: p.source,
                    web_url: p.web_url,
                    created_at: p.created_at,
                    updated_at: p.updated_at,
                },
            )
            .await
    }

    async fn list_ci_jobs(&self, repo: &RepoRef, run_id: u64) -> Result<Listing<CiJob>> {
        let url = self.project_url(repo, &["pipelines", &run_id.to_string(), "jobs"])?;
        let jobs: Listing<Job> = self.http.all(url).await?;
        Ok(jobs.map(|j| CiJob {
            id: j.id,
            run_id,
            state: ci_state(&j.status, j.allow_failure),
            name: j.name,
            stage: j.stage,
            log_url: j.web_url,
            started_at: j.started_at,
            finished_at: j.finished_at,
        }))
    }

    async fn rerun_ci(&self, repo: &RepoRef, target: RerunTarget) -> Result<()> {
        let url = match target {
            RerunTarget::Run { run_id } | RerunTarget::FailedJobs { run_id } => {
                self.project_url(repo, &["pipelines", &run_id.to_string(), "retry"])?
            }
            RerunTarget::Job { job_id, .. } => {
                self.project_url(repo, &["jobs", &job_id.to_string(), "retry"])?
            }
        };
        self.http.execute(Method::POST, url, None).await
    }

    async fn list_releases(&self, repo: &RepoRef, cursor: Option<&str>) -> Result<Page<Release>> {
        let url = self.project_url(repo, &["releases"])?;
        self.http
            .page(url, cursor, None, |r: RawRelease| r.into())
            .await
    }

    async fn create_release(&self, repo: &RepoRef, new: &NewRelease) -> Result<Release> {
        if new.draft || new.prerelease {
            return Err(ForgeError::unsupported("draft and pre-releases"));
        }
        let mut body = json!({
            "tag_name": new.tag_name,
            "name": new.name,
            "description": new.body,
        });
        if let Some(target) = &new.target {
            body["ref"] = json!(target);
        }
        let url = self.project_url(repo, &["releases"])?;
        let raw: RawRelease = self.http.request(Method::POST, url, &body).await?;
        Ok(raw.into())
    }
}
