//! Gitea and Forgejo (API v1). Their differences are keyed on [`PlatformKind`].

use async_trait::async_trait;
use reqwest::Method;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use url::Url;

use crate::auth::Credential;
use crate::common::*;
use crate::error::{ForgeError, Result};
use crate::forge::Forge;
use crate::http::{AuthStyle, Http, check_repo, check_segment};
use crate::model::*;

/// Title prefix marking a draft, among the server's default ones.
const DRAFT_PREFIX: &str = "WIP: ";

#[derive(Debug)]
pub(crate) struct Gitea {
    http: Http,
    forgejo: bool,
}

#[derive(Deserialize)]
struct RepoSearch {
    data: Vec<RawRepo>,
}

#[derive(Deserialize)]
struct Runs {
    #[serde(default, deserialize_with = "nullable")]
    workflow_runs: Vec<Run>,
}

/// Covers Gitea's GitHub-like run and Forgejo's own shape.
#[derive(Deserialize)]
struct Run {
    id: u64,
    display_title: Option<String>,
    title: Option<String>,
    status: String,
    conclusion: Option<String>,
    head_branch: Option<String>,
    prettyref: Option<String>,
    head_sha: Option<String>,
    commit_sha: Option<String>,
    event: Option<String>,
    html_url: Option<String>,
    #[serde(alias = "created")]
    created_at: Option<String>,
    #[serde(alias = "updated")]
    updated_at: Option<String>,
}

/// Gitea wraps the jobs of a run, Forgejo returns a bare list.
#[derive(Deserialize)]
#[serde(untagged)]
enum Jobs {
    Wrapped { jobs: Option<Vec<Job>> },
    Bare(Vec<Job>),
}

#[derive(Deserialize)]
struct Job {
    id: u64,
    run_id: Option<u64>,
    name: String,
    status: String,
    conclusion: Option<String>,
    html_url: Option<String>,
    started_at: Option<String>,
    completed_at: Option<String>,
}

fn state_word(state: IssueState) -> &'static str {
    match state {
        IssueState::Open => "open",
        IssueState::Closed => "closed",
    }
}

fn diff_comment(comment: &DiffComment) -> Result<Value> {
    if comment.new_line.is_none() && comment.old_line.is_none() {
        return Err(ForgeError::validation("a diff comment needs a line"));
    }
    // A position of zero means "not on this side".
    let (new, old) = match comment.new_line {
        Some(line) => (line, 0),
        None => (0, comment.old_line.unwrap_or_default()),
    };
    Ok(json!({
        "path": comment.path,
        "body": comment.body,
        "new_position": new,
        "old_position": old,
    }))
}

impl Gitea {
    pub fn new(api: Url, forgejo: bool, credential: Credential) -> Result<Self> {
        Ok(Self {
            http: Http::new(api, AuthStyle::Token, Vec::new(), "limit", credential)?,
            forgejo,
        })
    }

    /// `/repos/{owner}/{name}/...`
    fn repo_url(&self, repo: &RepoRef, rest: &[&str]) -> Result<Url> {
        check_repo(&repo.owner, &repo.name)?;
        let mut segments = vec!["repos", &repo.owner, &repo.name];
        segments.extend(rest);
        Ok(self.http.url(&segments))
    }

    async fn me(&self) -> Result<RawUser> {
        self.http.get(self.http.url(&["user"])).await
    }

    async fn raw_labels(&self, repo: &RepoRef) -> Result<Listing<RawLabel>> {
        let mut labels: Listing<RawLabel> =
            self.http.all(self.repo_url(repo, &["labels"])?).await?;
        let url = self.http.url(&["orgs", &repo.owner, "labels"]);
        match self.http.all::<RawLabel>(url).await {
            Ok(shared) => labels.append(shared),
            // The owner is a user, or the token may not read the organisation.
            Err(ForgeError::NotFound { .. } | ForgeError::Forbidden { .. }) => {}
            Err(error) => return Err(error),
        }
        Ok(labels)
    }

    /// The API identifies labels by number.
    async fn label_ids(&self, repo: &RepoRef, names: &[String]) -> Result<Vec<u64>> {
        if names.is_empty() {
            return Ok(Vec::new());
        }
        let labels = self.raw_labels(repo).await?;
        names
            .iter()
            .map(|name| {
                labels
                    .items
                    .iter()
                    .find(|l| &l.name == name)
                    .map(|l| l.id)
                    .ok_or_else(|| ForgeError::validation(format!("unknown label: {name}")))
            })
            .collect()
    }

    async fn state(
        &self,
        repo: &RepoRef,
        kind: &str,
        number: u64,
        state: IssueState,
    ) -> Result<()> {
        let url = self.repo_url(repo, &[kind, &number.to_string()])?;
        let body = json!({ "state": state_word(state) });
        self.http.execute(Method::PATCH, url, Some(&body)).await
    }

    async fn post_review(&self, repo: &RepoRef, number: u64, body: Value) -> Result<()> {
        let url = self.repo_url(repo, &["pulls", &number.to_string(), "reviews"])?;
        self.http.execute(Method::POST, url, Some(&body)).await
    }

    async fn raw_reviews(&self, repo: &RepoRef, number: u64) -> Result<Listing<RawReview>> {
        let url = self.repo_url(repo, &["pulls", &number.to_string(), "reviews"])?;
        self.http.all(url).await
    }
}

#[async_trait]
impl Forge for Gitea {
    fn kind(&self) -> PlatformKind {
        if self.forgejo {
            PlatformKind::Forgejo
        } else {
            PlatformKind::Gitea
        }
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities {
            draft_pull_requests: true,
            reviewers: true,
            request_changes: true,
            resolve_threads: !self.forgejo,
            merge_methods: vec![
                MergeMethod::Merge,
                MergeMethod::Squash,
                MergeMethod::Rebase,
                MergeMethod::RebaseMerge,
                MergeMethod::FastForward,
            ],
            delete_branch_on_merge: true,
            internal_visibility: false,
            fork_with_name: true,
            rerun_run: true,
            rerun_failed_jobs: !self.forgejo,
            rerun_job: true,
            draft_releases: true,
            prereleases: true,
            scope_detection: false,
        }
    }

    fn set_credential(&self, credential: Credential) {
        self.http.set_credential(credential);
    }

    async fn current_user(&self) -> Result<CurrentUser> {
        Ok(CurrentUser {
            user: self.me().await?.into(),
            scopes: None,
            missing_scopes: Vec::new(),
        })
    }

    async fn list_repositories(&self, query: &RepoQuery) -> Result<Page<Repository>> {
        let search = query.search.as_deref().map(str::trim).unwrap_or_default();
        let cursor = query.cursor.as_deref();
        let mine = query.scope == RepoScope::Mine;
        if mine && search.is_empty() {
            let url = self.http.url(&["user", "repos"]);
            return self
                .http
                .page(url, cursor, query.per_page, |r: RawRepo| r.into())
                .await;
        }
        let mut url = self.http.url_with(&["repos", "search"], &[("q", search)]);
        if mine {
            let id = self.me().await?.id.to_string();
            url.query_pairs_mut().append_pair("uid", &id);
        }
        let (found, next): (RepoSearch, _) =
            self.http.get_page(url, cursor, query.per_page).await?;
        Ok(Page {
            items: found.data.into_iter().map(Into::into).collect(),
            next,
        })
    }

    async fn list_owners(&self) -> Result<Listing<Owner>> {
        let raw: Listing<RawOrganisation> = self.http.all(self.http.url(&["user", "orgs"])).await?;
        Ok(raw.turn(owners))
    }

    async fn get_repository(&self, repo: &RepoRef) -> Result<Repository> {
        let raw: RawRepo = self.http.get(self.repo_url(repo, &[])?).await?;
        Ok(raw.into())
    }

    async fn create_repository(&self, new: &NewRepository) -> Result<Repository> {
        if new.visibility == Visibility::Internal {
            return Err(ForgeError::unsupported("internal repositories"));
        }
        let url = match &new.owner {
            Some(owner) if !owner.eq_ignore_ascii_case(&self.me().await?.login) => {
                check_segment(owner)?;
                self.http.url(&["orgs", owner, "repos"])
            }
            _ => self.http.url(&["user", "repos"]),
        };
        let body = json!({
            "name": new.name,
            "description": new.description,
            "private": new.visibility == Visibility::Private,
            "auto_init": new.auto_init,
        });
        let raw: RawRepo = self.http.request(Method::POST, url, &body).await?;
        Ok(raw.into())
    }

    async fn fork_repository(&self, repo: &RepoRef, options: &ForkOptions) -> Result<Repository> {
        let mut body = Map::new();
        if let Some(owner) = &options.owner {
            body.insert("organization".into(), json!(owner));
        }
        if let Some(name) = &options.name {
            body.insert("name".into(), json!(name));
        }
        let url = self.repo_url(repo, &["forks"])?;
        let raw: RawRepo = self
            .http
            .request(Method::POST, url, &Value::Object(body))
            .await?;
        Ok(raw.into())
    }

    async fn list_pull_requests(
        &self,
        repo: &RepoRef,
        filter: &PullRequestFilter,
    ) -> Result<Page<PullRequest>> {
        use PullRequestStateFilter as State;
        let search = filter.search.as_deref().map(str::trim).unwrap_or_default();
        let state = match filter.state {
            State::Open => "open",
            State::Closed | State::Merged => "closed",
            State::All => "all",
        };
        // The server cannot tell merged from closed.
        let keep = |p: &PullRequest| match filter.state {
            State::Closed => p.state == PullRequestState::Closed,
            State::Merged => p.state == PullRequestState::Merged,
            State::Open | State::All => true,
        };
        let cursor = filter.cursor.as_deref();
        let mut page = if search.is_empty() && filter.labels.is_empty() {
            let mut url = self.repo_url(repo, &["pulls"])?;
            {
                let mut query = url.query_pairs_mut();
                query.append_pair("state", state);
                query.append_pair("sort", "recentupdate");
                if let Some(author) = &filter.author {
                    query.append_pair("poster", author);
                }
                if let Some(branch) = &filter.target_branch {
                    let name = if self.forgejo { "base" } else { "base_branch" };
                    query.append_pair(name, branch);
                }
            }
            self.http
                .page(url, cursor, filter.per_page, |p: RawPull| p.into())
                .await?
        } else {
            if filter.target_branch.is_some() {
                return Err(ForgeError::unsupported(
                    "filtering by target branch together with a text or label search",
                ));
            }
            let mut url = self.repo_url(repo, &["issues"])?;
            {
                let mut query = url.query_pairs_mut();
                query.append_pair("type", "pulls");
                query.append_pair("state", state);
                if !search.is_empty() {
                    query.append_pair("q", search);
                }
                if !filter.labels.is_empty() {
                    query.append_pair("labels", &filter.labels.join(","));
                }
                if let Some(author) = &filter.author {
                    query.append_pair("created_by", author);
                }
            }
            self.http
                .page(url, cursor, filter.per_page, pull_from_issue)
                .await?
        };
        page.items.retain(keep);
        Ok(page)
    }

    async fn get_pull_request(&self, repo: &RepoRef, number: u64) -> Result<PullRequest> {
        let url = self.repo_url(repo, &["pulls", &number.to_string()])?;
        let raw: RawPull = self.http.get(url).await?;
        Ok(raw.into())
    }

    async fn create_pull_request(
        &self,
        repo: &RepoRef,
        new: &NewPullRequest,
    ) -> Result<CreatedPullRequest> {
        let labels = self.label_ids(repo, &new.labels).await?;
        let title = if new.draft {
            format!("{DRAFT_PREFIX}{}", new.title)
        } else {
            new.title.clone()
        };
        let head = match &new.source_repo {
            Some(source) => format!("{}:{}", source.owner, new.source_branch),
            None => new.source_branch.clone(),
        };
        let body = json!({
            "title": title,
            "body": new.body,
            "head": head,
            "base": new.target_branch,
            "labels": labels,
        });
        let url = self.repo_url(repo, &["pulls"])?;
        let raw: RawPull = self.http.request(Method::POST, url, &body).await?;
        let mut pull_request = PullRequest::from(raw);
        let mut warnings = Vec::new();
        if !new.reviewers.is_empty() {
            let number = pull_request.number.to_string();
            let url = self.repo_url(repo, &["pulls", &number, "requested_reviewers"])?;
            let body = json!({ "reviewers": new.reviewers });
            match self.http.execute(Method::POST, url, Some(&body)).await {
                Ok(()) => match self.get_pull_request(repo, pull_request.number).await {
                    Ok(updated) => pull_request = updated,
                    Err(error) => warnings.push(error),
                },
                Err(error) => warnings.push(error),
            }
        }
        Ok(CreatedPullRequest {
            pull_request,
            warnings,
        })
    }

    async fn pull_request_commits(&self, repo: &RepoRef, number: u64) -> Result<Listing<Commit>> {
        let url = self.repo_url(repo, &["pulls", &number.to_string(), "commits"])?;
        let raw: Listing<RawCommit> = self.http.all(url).await?;
        Ok(raw.map(Into::into))
    }

    async fn pull_request_files(
        &self,
        repo: &RepoRef,
        number: u64,
    ) -> Result<Listing<ChangedFile>> {
        let url = self.repo_url(repo, &["pulls", &number.to_string(), "files"])?;
        let raw: Listing<RawFile> = self.http.all(url).await?;
        Ok(raw.map(Into::into))
    }

    async fn pull_request_threads(
        &self,
        repo: &RepoRef,
        number: u64,
    ) -> Result<Listing<ReviewThread>> {
        let index = number.to_string();
        let general: Listing<RawComment> = self
            .http
            .all(self.repo_url(repo, &["issues", &index, "comments"])?)
            .await?;
        // Diff comments are only reachable review by review.
        let mut diff: Vec<RawComment> = Vec::new();
        let reviews = self.raw_reviews(repo, number).await?;
        let mut truncated = general.truncated || reviews.truncated;
        for review in reviews.items {
            if review.comments_count == 0 {
                continue;
            }
            let id = review.id.to_string();
            let url = self.repo_url(repo, &["pulls", &index, "reviews", &id, "comments"])?;
            let comments: Listing<RawComment> = self.http.all(url).await?;
            truncated |= comments.truncated;
            diff.extend(comments.items);
        }
        let line = |value: Option<u32>| value.filter(|&n| n > 0);
        let mut threads = group_threads(
            diff,
            |c| {
                format!(
                    "{:?}:{:?}:{:?}",
                    c.path,
                    line(c.position),
                    line(c.original_position)
                )
            },
            |c| ReviewThread {
                id: c.id.to_string(),
                // Forgejo tells who resolved a discussion, but its API cannot do it.
                resolved: Some(false),
                path: c.path.clone(),
                old_line: line(c.original_position).filter(|_| line(c.position).is_none()),
                new_line: line(c.position),
                comments: Vec::new(),
            },
        );
        threads.extend(general.items.into_iter().map(general_thread));
        sort_threads(&mut threads);
        Ok(Listing {
            items: threads,
            truncated,
        })
    }

    async fn pull_request_reviews(&self, repo: &RepoRef, number: u64) -> Result<Listing<Review>> {
        let raw = self.raw_reviews(repo, number).await?;
        Ok(raw.turn(|raw| {
            raw.into_iter()
                // Review requests are listed among the reviews.
                .filter(|r| r.state.as_deref() != Some("REQUEST_REVIEW"))
                .map(Into::into)
                .collect()
        }))
    }

    async fn comment_pull_request(&self, repo: &RepoRef, number: u64, body: &str) -> Result<()> {
        self.comment_issue(repo, number, body).await
    }

    async fn comment_on_diff(
        &self,
        repo: &RepoRef,
        number: u64,
        comment: &DiffComment,
    ) -> Result<()> {
        let body = json!({ "event": "COMMENT", "comments": [diff_comment(comment)?] });
        self.post_review(repo, number, body).await
    }

    async fn reply_to_thread(
        &self,
        repo: &RepoRef,
        number: u64,
        thread_id: &str,
        body: &str,
    ) -> Result<()> {
        if thread_id.starts_with("comment:") {
            return self.comment_issue(repo, number, body).await;
        }
        // A reply is a new comment at the same place.
        let threads = self.pull_request_threads(repo, number).await?;
        let thread = threads
            .items
            .into_iter()
            .find(|t| t.id == thread_id)
            .ok_or_else(|| ForgeError::NotFound {
                message: "discussion not found".into(),
            })?;
        let comment = DiffComment {
            body: body.to_owned(),
            path: thread.path.unwrap_or_default(),
            old_path: None,
            old_line: thread.old_line,
            new_line: thread.new_line,
        };
        self.comment_on_diff(repo, number, &comment).await
    }

    async fn resolve_thread(
        &self,
        repo: &RepoRef,
        _: u64,
        thread_id: &str,
        resolved: bool,
    ) -> Result<()> {
        if self.forgejo {
            return Err(ForgeError::unsupported(
                "resolving threads through the Forgejo API",
            ));
        }
        let id: u64 = thread_id
            .parse()
            .map_err(|_| ForgeError::validation("this discussion cannot be resolved"))?;
        let action = if resolved { "resolve" } else { "unresolve" };
        let url = self.repo_url(repo, &["pulls", "comments", &id.to_string(), action])?;
        self.http.execute(Method::POST, url, None).await
    }

    async fn submit_review(
        &self,
        repo: &RepoRef,
        number: u64,
        review: &NewReview,
    ) -> Result<ActionOutcome> {
        let event = match review.verdict {
            ReviewVerdict::Comment => "COMMENT",
            ReviewVerdict::Approve => "APPROVED",
            ReviewVerdict::RequestChanges => "REQUEST_CHANGES",
        };
        let comments: Vec<Value> = review
            .comments
            .iter()
            .map(diff_comment)
            .collect::<Result<_>>()?;
        let mut body = json!({ "event": event, "body": review.body, "comments": comments });
        if let Some(sha) = &review.commit_sha {
            body["commit_id"] = json!(sha);
        }
        self.post_review(repo, number, body).await?;
        Ok(ActionOutcome::default())
    }

    async fn merge_pull_request(
        &self,
        repo: &RepoRef,
        number: u64,
        options: &MergeOptions,
    ) -> Result<ActionOutcome> {
        let method = match options.method {
            MergeMethod::Merge => "merge",
            MergeMethod::Squash => "squash",
            MergeMethod::Rebase => "rebase",
            MergeMethod::RebaseMerge => "rebase-merge",
            MergeMethod::FastForward => "fast-forward-only",
        };
        let (do_key, title_key, message_key) = if self.forgejo {
            ("Do", "MergeTitleField", "MergeMessageField")
        } else {
            ("do", "merge_title_field", "merge_message_field")
        };
        let mut body = json!({ "delete_branch_after_merge": options.delete_branch });
        body[do_key] = json!(method);
        if let Some(title) = &options.commit_title {
            body[title_key] = json!(title);
        }
        if let Some(message) = &options.commit_message {
            body[message_key] = json!(message);
        }
        if let Some(sha) = &options.expected_head_sha {
            body["head_commit_id"] = json!(sha);
        }
        let url = self.repo_url(repo, &["pulls", &number.to_string(), "merge"])?;
        self.http.execute(Method::POST, url, Some(&body)).await?;
        Ok(ActionOutcome::default())
    }

    async fn set_pull_request_state(
        &self,
        repo: &RepoRef,
        number: u64,
        state: IssueState,
    ) -> Result<()> {
        self.state(repo, "pulls", number, state).await
    }

    fn pull_request_ref(&self, number: u64) -> String {
        pull_ref(number)
    }

    async fn list_issues(&self, repo: &RepoRef, filter: &IssueFilter) -> Result<Page<Issue>> {
        let mut url = self.repo_url(repo, &["issues"])?;
        {
            let mut query = url.query_pairs_mut();
            query.append_pair("type", "issues");
            query.append_pair(
                "state",
                match filter.state {
                    IssueStateFilter::Open => "open",
                    IssueStateFilter::Closed => "closed",
                    IssueStateFilter::All => "all",
                },
            );
            if let Some(search) = filter.search.as_deref().filter(|s| !s.trim().is_empty()) {
                query.append_pair("q", search.trim());
            }
            if !filter.labels.is_empty() {
                query.append_pair("labels", &filter.labels.join(","));
            }
            if let Some(author) = &filter.author {
                query.append_pair("created_by", author);
            }
            if let Some(assignee) = &filter.assignee {
                query.append_pair("assigned_by", assignee);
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
        let url = self.repo_url(repo, &["issues", &number.to_string()])?;
        let raw: RawIssue = self.http.get(url).await?;
        Ok(raw.into())
    }

    async fn create_issue(&self, repo: &RepoRef, new: &NewIssue) -> Result<Issue> {
        let body = json!({
            "title": new.title,
            "body": new.body,
            "labels": self.label_ids(repo, &new.labels).await?,
            "assignees": new.assignees,
        });
        let url = self.repo_url(repo, &["issues"])?;
        let raw: RawIssue = self.http.request(Method::POST, url, &body).await?;
        Ok(raw.into())
    }

    async fn issue_comments(&self, repo: &RepoRef, number: u64) -> Result<Listing<Comment>> {
        let url = self.repo_url(repo, &["issues", &number.to_string(), "comments"])?;
        let raw: Listing<RawComment> = self.http.all(url).await?;
        Ok(raw.map(RawComment::into_comment))
    }

    async fn comment_issue(&self, repo: &RepoRef, number: u64, body: &str) -> Result<()> {
        let url = self.repo_url(repo, &["issues", &number.to_string(), "comments"])?;
        self.http
            .execute(Method::POST, url, Some(&json!({ "body": body })))
            .await
    }

    async fn set_issue_state(&self, repo: &RepoRef, number: u64, state: IssueState) -> Result<()> {
        self.state(repo, "issues", number, state).await
    }

    async fn list_labels(&self, repo: &RepoRef) -> Result<Listing<Label>> {
        Ok(self.raw_labels(repo).await?.turn(labels))
    }

    async fn set_labels(
        &self,
        repo: &RepoRef,
        _: Subject,
        number: u64,
        names: &[String],
    ) -> Result<()> {
        let body = json!({ "labels": self.label_ids(repo, names).await? });
        let url = self.repo_url(repo, &["issues", &number.to_string(), "labels"])?;
        self.http.execute(Method::PUT, url, Some(&body)).await
    }

    async fn list_assignable_users(&self, repo: &RepoRef) -> Result<Listing<User>> {
        let raw: Listing<RawUser> = self.http.all(self.repo_url(repo, &["assignees"])?).await?;
        Ok(raw.turn(users))
    }

    async fn set_assignees(
        &self,
        repo: &RepoRef,
        _: Subject,
        number: u64,
        logins: &[String],
    ) -> Result<()> {
        let url = self.repo_url(repo, &["issues", &number.to_string()])?;
        self.http
            .execute(Method::PATCH, url, Some(&json!({ "assignees": logins })))
            .await
    }

    async fn commit_status(&self, repo: &RepoRef, sha: &str) -> Result<CommitStatus> {
        check_segment(sha)?;
        let url = self.repo_url(repo, &["commits", sha, "status"])?;
        let combined: RawCombinedStatus = self.http.get(url).await?;
        let checks: Vec<Check> = combined.statuses.into_iter().map(Into::into).collect();
        Ok(CommitStatus {
            state: CiState::aggregate(checks.iter().map(|c| c.state)),
            checks,
        })
    }

    async fn list_ci_runs(&self, repo: &RepoRef, filter: &RunFilter) -> Result<Page<CiRun>> {
        let mut url = self.repo_url(repo, &["actions", "runs"])?;
        if let Some(branch) = &filter.branch {
            if self.forgejo {
                url.query_pairs_mut()
                    .append_pair("ref", &format!("refs/heads/{branch}"));
            } else {
                url.query_pairs_mut().append_pair("branch", branch);
            }
        }
        if let Some(sha) = &filter.sha {
            url.query_pairs_mut().append_pair("head_sha", sha);
        }
        let (runs, next): (Runs, _) = self
            .http
            .get_page(url, filter.cursor.as_deref(), filter.per_page)
            .await?;
        let items = runs
            .workflow_runs
            .into_iter()
            .map(|r| CiRun {
                id: r.id,
                state: ci_state(&r.status, r.conclusion.as_deref()),
                name: r.display_title.or(r.title).unwrap_or_default(),
                branch: r.head_branch.or(r.prettyref),
                sha: r.head_sha.or(r.commit_sha).unwrap_or_default(),
                event: r.event,
                web_url: r.html_url,
                created_at: r.created_at,
                updated_at: r.updated_at,
            })
            .collect();
        Ok(Page { items, next })
    }

    async fn list_ci_jobs(&self, repo: &RepoRef, run_id: u64) -> Result<Listing<CiJob>> {
        let url = self.repo_url(repo, &["actions", "runs", &run_id.to_string(), "jobs"])?;
        let jobs = self
            .http
            .all_wrapped(url, |page: Jobs| match page {
                Jobs::Wrapped { jobs } => jobs.unwrap_or_default(),
                Jobs::Bare(jobs) => jobs,
            })
            .await?;
        Ok(jobs.map(|j| CiJob {
            id: j.id,
            run_id: j.run_id.unwrap_or(run_id),
            state: ci_state(&j.status, j.conclusion.as_deref()),
            name: j.name,
            stage: None,
            log_url: j.html_url,
            started_at: j.started_at,
            finished_at: j.completed_at,
        }))
    }

    async fn rerun_ci(&self, repo: &RepoRef, target: RerunTarget) -> Result<()> {
        let url = match target {
            RerunTarget::Run { run_id } => {
                self.repo_url(repo, &["actions", "runs", &run_id.to_string(), "rerun"])?
            }
            RerunTarget::FailedJobs { run_id } => {
                if self.forgejo {
                    return Err(ForgeError::unsupported("re-running only the failed jobs"));
                }
                let run = run_id.to_string();
                self.repo_url(repo, &["actions", "runs", &run, "rerun-failed-jobs"])?
            }
            RerunTarget::Job { run_id, job_id } => {
                let (run, job) = (run_id.to_string(), job_id.to_string());
                if self.forgejo {
                    self.repo_url(repo, &["actions", "jobs", &job, "rerun"])?
                } else {
                    self.repo_url(repo, &["actions", "runs", &run, "jobs", &job, "rerun"])?
                }
            }
        };
        self.http.execute(Method::POST, url, None).await
    }

    async fn list_releases(&self, repo: &RepoRef, cursor: Option<&str>) -> Result<Page<Release>> {
        let url = self.repo_url(repo, &["releases"])?;
        self.http
            .page(url, cursor, None, |r: RawRelease| r.into())
            .await
    }

    async fn create_release(&self, repo: &RepoRef, new: &NewRelease) -> Result<Release> {
        let mut body = json!({
            "tag_name": new.tag_name,
            "name": new.name,
            "body": new.body,
            "draft": new.draft,
            "prerelease": new.prerelease,
        });
        if let Some(target) = &new.target {
            body["target_commitish"] = json!(target);
        }
        let url = self.repo_url(repo, &["releases"])?;
        let raw: RawRelease = self.http.request(Method::POST, url, &body).await?;
        Ok(raw.into())
    }
}
