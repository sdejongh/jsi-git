//! GitHub and GitHub Enterprise Server (REST API).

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

/// How many commits of a pull request the API gives at most.
const MAX_PULL_COMMITS: usize = 250;

/// Discussions read to know which are resolved, by hundreds.
const THREAD_PAGES: usize = 10;

const THREADS_QUERY: &str = "query($owner:String!,$name:String!,$number:Int!,$after:String){\
repository(owner:$owner,name:$name){pullRequest(number:$number){\
reviewThreads(first:100,after:$after){pageInfo{hasNextPage endCursor}\
nodes{id isResolved comments(first:1){nodes{databaseId}}}}}}}";

/// Pages of the user's repositories read when searching among them.
const OWN_SEARCH_PAGES: usize = 10;

#[derive(Debug)]
pub(crate) struct GitHub {
    http: Http,
}

#[derive(Deserialize)]
struct Search<T> {
    items: Vec<T>,
}

/// Whether a discussion is resolved, and its name in the GraphQL API.
struct ThreadState {
    id: String,
    /// The first comment, which names the discussion in the REST API.
    comment: u64,
    resolved: bool,
}

#[derive(Deserialize)]
struct CheckRuns {
    check_runs: Vec<CheckRun>,
}

#[derive(Deserialize)]
struct CheckRunOutput {
    title: Option<String>,
}

#[derive(Deserialize)]
struct CheckRun {
    name: String,
    status: String,
    conclusion: Option<String>,
    html_url: Option<String>,
    output: Option<CheckRunOutput>,
}

#[derive(Deserialize)]
struct Runs {
    workflow_runs: Vec<Run>,
}

#[derive(Deserialize)]
struct Run {
    id: u64,
    name: Option<String>,
    display_title: Option<String>,
    status: Option<String>,
    conclusion: Option<String>,
    head_branch: Option<String>,
    head_sha: String,
    event: Option<String>,
    html_url: Option<String>,
    created_at: Option<String>,
    updated_at: Option<String>,
}

#[derive(Deserialize)]
struct Jobs {
    jobs: Vec<Job>,
}

#[derive(Deserialize)]
struct Job {
    id: u64,
    run_id: u64,
    name: String,
    status: String,
    conclusion: Option<String>,
    html_url: Option<String>,
    started_at: Option<String>,
    completed_at: Option<String>,
}

impl GitHub {
    pub fn new(api: Url, credential: Credential) -> Result<Self> {
        let extra = vec![("x-github-api-version", "2022-11-28")];
        Ok(Self {
            http: Http::new(api, AuthStyle::Bearer, extra, "per_page", credential)?,
        })
    }

    /// `/repos/{owner}/{name}/...`
    fn repo_url(&self, repo: &RepoRef, rest: &[&str]) -> Result<Url> {
        check_repo(&repo.owner, &repo.name)?;
        let mut segments = vec!["repos", &repo.owner, &repo.name];
        segments.extend(rest);
        Ok(self.http.url(&segments))
    }

    async fn search_issues<T>(
        &self,
        query: String,
        cursor: Option<&str>,
        per_page: Option<u32>,
        convert: fn(RawIssue) -> T,
    ) -> Result<Page<T>> {
        let url = self
            .http
            .url_with(&["search", "issues"], &[("q", &query), ("sort", "updated")]);
        let (found, next): (Search<RawIssue>, _) =
            self.http.get_page(url, cursor, per_page).await?;
        Ok(Page {
            items: found.items.into_iter().map(convert).collect(),
            next,
        })
    }

    /// What only the GraphQL API gives. It answers 200 even when it fails.
    async fn graphql(&self, query: &str, variables: Value) -> Result<Value> {
        let body = json!({ "query": query, "variables": variables });
        let answer: Value = self
            .http
            .request(Method::POST, self.http.graphql_url(), &body)
            .await?;
        let Some(error) = answer.get("errors").and_then(|errors| errors.get(0)) else {
            return Ok(answer);
        };
        let text = |key: &str| error.get(key).and_then(Value::as_str).unwrap_or_default();
        let message = self.http.scrub(text("message"));
        Err(match text("type") {
            "FORBIDDEN" | "INSUFFICIENT_SCOPES" => ForgeError::Forbidden {
                message,
                required_scopes: Vec::new(),
            },
            "NOT_FOUND" => ForgeError::NotFound { message },
            "RATE_LIMITED" => ForgeError::RateLimited {
                message,
                reset_at: None,
            },
            _ => ForgeError::UnexpectedResponse {
                status: None,
                message,
            },
        })
    }

    async fn thread_states(&self, repo: &RepoRef, number: u64) -> Result<Vec<ThreadState>> {
        let mut states = Vec::new();
        let mut after = Value::Null;
        for _ in 0..THREAD_PAGES {
            let variables = json!({
                "owner": repo.owner, "name": repo.name, "number": number, "after": after,
            });
            let answer = self.graphql(THREADS_QUERY, variables).await?;
            let threads = &answer["data"]["repository"]["pullRequest"]["reviewThreads"];
            for node in threads["nodes"].as_array().into_iter().flatten() {
                if let (Some(id), Some(resolved), Some(comment)) = (
                    node["id"].as_str(),
                    node["isResolved"].as_bool(),
                    node["comments"]["nodes"][0]["databaseId"].as_u64(),
                ) {
                    states.push(ThreadState {
                        id: id.to_owned(),
                        comment,
                        resolved,
                    });
                }
            }
            if threads["pageInfo"]["hasNextPage"] != json!(true) {
                break;
            }
            after = threads["pageInfo"]["endCursor"].clone();
        }
        Ok(states)
    }

    async fn state(
        &self,
        repo: &RepoRef,
        kind: &str,
        number: u64,
        state: IssueState,
    ) -> Result<()> {
        let url = self.repo_url(repo, &[kind, &number.to_string()])?;
        let state = match state {
            IssueState::Open => "open",
            IssueState::Closed => "closed",
        };
        self.http
            .execute(Method::PATCH, url, Some(&json!({ "state": state })))
            .await
    }
}

/// A search qualifier with a quoted value.
fn qualifier(name: &str, value: &str) -> String {
    format!(" {name}:\"{}\"", value.replace('"', ""))
}

fn diff_position(comment: &DiffComment) -> Result<(u32, &'static str)> {
    match (comment.new_line, comment.old_line) {
        (Some(line), _) => Ok((line, "RIGHT")),
        (None, Some(line)) => Ok((line, "LEFT")),
        (None, None) => Err(ForgeError::validation("a diff comment needs a line")),
    }
}

fn diff_comment(comment: &DiffComment) -> Result<Value> {
    let (line, side) = diff_position(comment)?;
    Ok(json!({ "path": comment.path, "body": comment.body, "line": line, "side": side }))
}

#[async_trait]
impl Forge for GitHub {
    fn kind(&self) -> PlatformKind {
        PlatformKind::GitHub
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities {
            draft_pull_requests: true,
            reviewers: true,
            request_changes: true,
            resolve_threads: true,
            merge_methods: vec![MergeMethod::Merge, MergeMethod::Squash, MergeMethod::Rebase],
            delete_branch_on_merge: true,
            internal_visibility: true,
            fork_with_name: true,
            rerun_run: true,
            rerun_failed_jobs: true,
            rerun_job: true,
            draft_releases: true,
            prereleases: true,
            scope_detection: true,
        }
    }

    fn set_credential(&self, credential: Credential) {
        self.http.set_credential(credential);
    }

    async fn current_user(&self) -> Result<CurrentUser> {
        let response = self
            .http
            .send(Method::GET, self.http.url(&["user"]), None)
            .await?;
        let user: RawUser = self.http.parse(&response)?;
        // Fine-grained and app tokens do not send this header.
        let scopes: Option<Vec<String>> = response
            .headers
            .get("x-oauth-scopes")
            .and_then(|v| v.to_str().ok())
            .map(|v| {
                v.split(',')
                    .map(|s| s.trim().to_owned())
                    .filter(|s| !s.is_empty())
                    .collect()
            });
        let missing_scopes = match &scopes {
            Some(scopes) if !scopes.iter().any(|s| s == "repo") => vec!["repo".to_owned()],
            _ => Vec::new(),
        };
        Ok(CurrentUser {
            user: user.into(),
            scopes,
            missing_scopes,
        })
    }

    async fn list_repositories(&self, query: &RepoQuery) -> Result<Page<Repository>> {
        let search = query.search.as_deref().map(str::trim).unwrap_or_default();
        let cursor = query.cursor.as_deref();
        if query.scope == RepoScope::All {
            // GitHub has no "every public repository" listing worth showing.
            if search.is_empty() {
                return Ok(Page {
                    items: Vec::new(),
                    next: None,
                });
            }
            let q = format!("{search} fork:true");
            let url = self
                .http
                .url_with(&["search", "repositories"], &[("q", &q)]);
            let (found, next): (Search<RawRepo>, _) =
                self.http.get_page(url, cursor, query.per_page).await?;
            return Ok(Page {
                items: found.items.into_iter().map(Into::into).collect(),
                next,
            });
        }
        let mut url = self.http.url_with(
            &["user", "repos"],
            &[
                ("affiliation", "owner,collaborator,organization_member"),
                ("sort", "updated"),
            ],
        );
        if search.is_empty() {
            return self
                .http
                .page(url, cursor, query.per_page, |r: RawRepo| r.into())
                .await;
        }
        // The API cannot search the user's own repositories: filter them here.
        let needle = search.to_lowercase();
        let mut items = Vec::new();
        url.query_pairs_mut().append_pair("per_page", "100");
        let mut next = url.query().map(str::to_owned);
        for _ in 0..OWN_SEARCH_PAGES {
            let Some(current) = next else { break };
            let (page, following): (Vec<RawRepo>, _) = self
                .http
                .get_page(url.clone(), Some(&current), None)
                .await?;
            items.extend(
                page.into_iter()
                    .filter(|r| r.full_name.to_lowercase().contains(&needle))
                    .map(Repository::from),
            );
            next = following;
        }
        Ok(Page { items, next: None })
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
        let url = match &new.owner {
            // The user's own namespace has a different endpoint.
            Some(owner) if !owner.eq_ignore_ascii_case(&self.current_user().await?.user.login) => {
                check_segment(owner)?;
                self.http.url(&["orgs", owner, "repos"])
            }
            _ => self.http.url(&["user", "repos"]),
        };
        let mut body = json!({
            "name": new.name,
            "description": new.description,
            "private": new.visibility != Visibility::Public,
            "auto_init": new.auto_init,
        });
        if new.visibility == Visibility::Internal {
            body["visibility"] = json!("internal");
        }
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
        // The pulls endpoint cannot search, nor tell merged from closed.
        let needs_search = !search.is_empty()
            || !filter.labels.is_empty()
            || filter.author.is_some()
            || matches!(filter.state, State::Closed | State::Merged);
        if needs_search {
            check_repo(&repo.owner, &repo.name)?;
            let mut q = format!("repo:{} is:pr", repo.full_name());
            q.push_str(match filter.state {
                State::Open => " is:open",
                State::Closed => " is:closed is:unmerged",
                State::Merged => " is:merged",
                State::All => "",
            });
            if let Some(author) = &filter.author {
                q.push_str(&qualifier("author", author));
            }
            if let Some(branch) = &filter.target_branch {
                q.push_str(&qualifier("base", branch));
            }
            for label in &filter.labels {
                q.push_str(&qualifier("label", label));
            }
            if !search.is_empty() {
                q.push(' ');
                q.push_str(search);
            }
            return self
                .search_issues(
                    q,
                    filter.cursor.as_deref(),
                    filter.per_page,
                    pull_from_issue,
                )
                .await;
        }
        let mut url = self.repo_url(repo, &["pulls"])?;
        url.query_pairs_mut()
            .append_pair(
                "state",
                if filter.state == State::All {
                    "all"
                } else {
                    "open"
                },
            )
            .append_pair("sort", "updated")
            .append_pair("direction", "desc");
        if let Some(branch) = &filter.target_branch {
            url.query_pairs_mut().append_pair("base", branch);
        }
        self.http
            .page(
                url,
                filter.cursor.as_deref(),
                filter.per_page,
                |p: RawPull| p.into(),
            )
            .await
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
        let mut body = json!({
            "title": new.title,
            "body": new.body,
            "head": new.source_branch,
            "base": new.target_branch,
            "draft": new.draft,
        });
        if let Some(source) = &new.source_repo {
            body["head"] = json!(format!("{}:{}", source.owner, new.source_branch));
            // Required when both repositories belong to the same organisation.
            if source.owner == repo.owner && source.name != repo.name {
                body["head_repo"] = json!(source.full_name());
            }
        }
        let url = self.repo_url(repo, &["pulls"])?;
        let raw: RawPull = self.http.request(Method::POST, url, &body).await?;
        let mut pull_request = PullRequest::from(raw);
        let number = pull_request.number.to_string();
        let mut warnings = Vec::new();
        if !new.reviewers.is_empty() {
            let url = self.repo_url(repo, &["pulls", &number, "requested_reviewers"])?;
            let body = json!({ "reviewers": new.reviewers });
            match self.http.request::<RawPull>(Method::POST, url, &body).await {
                Ok(raw) => pull_request.reviewers = users(raw.requested_reviewers),
                Err(error) => warnings.push(error),
            }
        }
        if !new.labels.is_empty() {
            let url = self.repo_url(repo, &["issues", &number, "labels"])?;
            let body = json!({ "labels": new.labels });
            match self
                .http
                .request::<Vec<RawLabel>>(Method::POST, url, &body)
                .await
            {
                Ok(raw) => pull_request.labels = labels(raw),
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
        let mut commits: Listing<Commit> = raw.map(Into::into);
        // The platform stops there, without a word.
        commits.truncated |= commits.items.len() >= MAX_PULL_COMMITS;
        Ok(commits)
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
        let pull = number;
        let number = number.to_string();
        let general: Listing<RawComment> = self
            .http
            .all(self.repo_url(repo, &["issues", &number, "comments"])?)
            .await?;
        let diff: Listing<RawComment> = self
            .http
            .all(self.repo_url(repo, &["pulls", &number, "comments"])?)
            .await?;
        let root = |c: &RawComment| c.in_reply_to_id.unwrap_or(c.id);
        let truncated = general.truncated || diff.truncated;
        let mut threads = group_threads(
            diff.items,
            |c| root(c).to_string(),
            |c| {
                let line = c.line.or(c.original_line);
                let left = c.side.as_deref() == Some("LEFT");
                ReviewThread {
                    id: root(c).to_string(),
                    resolved: None,
                    path: c.path.clone(),
                    old_line: line.filter(|_| left),
                    new_line: line.filter(|_| !left),
                    comments: Vec::new(),
                }
            },
        );
        if !threads.is_empty() {
            // Without it the discussions are complete, except that they cannot be resolved.
            let states = self.thread_states(repo, pull).await.unwrap_or_default();
            for thread in &mut threads {
                let state = states.iter().find(|s| s.comment.to_string() == thread.id);
                thread.resolved = state.map(|s| s.resolved);
            }
        }
        threads.extend(general.items.into_iter().map(general_thread));
        sort_threads(&mut threads);
        Ok(Listing {
            items: threads,
            truncated,
        })
    }

    async fn pull_request_reviews(&self, repo: &RepoRef, number: u64) -> Result<Listing<Review>> {
        let url = self.repo_url(repo, &["pulls", &number.to_string(), "reviews"])?;
        let raw: Listing<RawReview> = self.http.all(url).await?;
        Ok(raw.map(Into::into))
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
        let pull = self.get_pull_request(repo, number).await?;
        let mut body = diff_comment(comment)?;
        body["commit_id"] = json!(pull.head_sha);
        let url = self.repo_url(repo, &["pulls", &number.to_string(), "comments"])?;
        self.http.execute(Method::POST, url, Some(&body)).await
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
        check_segment(thread_id)?;
        let url = self.repo_url(
            repo,
            &[
                "pulls",
                &number.to_string(),
                "comments",
                thread_id,
                "replies",
            ],
        )?;
        self.http
            .execute(Method::POST, url, Some(&json!({ "body": body })))
            .await
    }

    async fn resolve_thread(
        &self,
        repo: &RepoRef,
        number: u64,
        thread_id: &str,
        resolved: bool,
    ) -> Result<()> {
        let threads = self.thread_states(repo, number).await?;
        let thread = threads
            .iter()
            .find(|t| t.comment.to_string() == thread_id)
            .ok_or_else(|| ForgeError::NotFound {
                message: "discussion not found".into(),
            })?;
        let mutation = if resolved {
            "mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{id}}}"
        } else {
            "mutation($id:ID!){unresolveReviewThread(input:{threadId:$id}){thread{id}}}"
        };
        self.graphql(mutation, json!({ "id": thread.id }))
            .await
            .map(drop)
    }

    async fn submit_review(
        &self,
        repo: &RepoRef,
        number: u64,
        review: &NewReview,
    ) -> Result<ActionOutcome> {
        let event = match review.verdict {
            ReviewVerdict::Comment => "COMMENT",
            ReviewVerdict::Approve => "APPROVE",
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
        let url = self.repo_url(repo, &["pulls", &number.to_string(), "reviews"])?;
        self.http.execute(Method::POST, url, Some(&body)).await?;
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
            MergeMethod::RebaseMerge | MergeMethod::FastForward => {
                return Err(ForgeError::unsupported("this merge method"));
            }
        };
        let mut body = json!({ "merge_method": method });
        if let Some(title) = &options.commit_title {
            body["commit_title"] = json!(title);
        }
        if let Some(message) = &options.commit_message {
            body["commit_message"] = json!(message);
        }
        if let Some(sha) = &options.expected_head_sha {
            body["sha"] = json!(sha);
        }
        // Read before merging, to know which branch to delete.
        let pull = if options.delete_branch {
            Some(self.get_pull_request(repo, number).await?)
        } else {
            None
        };
        let url = self.repo_url(repo, &["pulls", &number.to_string(), "merge"])?;
        self.http.execute(Method::PUT, url, Some(&body)).await?;
        let mut outcome = ActionOutcome::default();
        if let Some(pull) = pull {
            // A branch of a fork belongs to its author: leave it.
            if let Some(branch) = pull.source_branch.filter(|_| !pull.from_fork) {
                let mut segments = vec!["git", "refs", "heads"];
                segments.extend(branch.split('/'));
                let url = self.repo_url(repo, &segments)?;
                if let Err(error) = self.http.execute(Method::DELETE, url, None).await {
                    outcome.warnings.push(error);
                }
            }
        }
        Ok(outcome)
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
        let state = match filter.state {
            IssueStateFilter::Open => "open",
            IssueStateFilter::Closed => "closed",
            IssueStateFilter::All => "all",
        };
        let search = filter.search.as_deref().map(str::trim).unwrap_or_default();
        if !search.is_empty() {
            check_repo(&repo.owner, &repo.name)?;
            let mut q = format!("repo:{} is:issue", repo.full_name());
            if state != "all" {
                q.push_str(&format!(" is:{state}"));
            }
            if let Some(author) = &filter.author {
                q.push_str(&qualifier("author", author));
            }
            if let Some(assignee) = &filter.assignee {
                q.push_str(&qualifier("assignee", assignee));
            }
            for label in &filter.labels {
                q.push_str(&qualifier("label", label));
            }
            q.push(' ');
            q.push_str(search);
            return self
                .search_issues(q, filter.cursor.as_deref(), filter.per_page, Issue::from)
                .await;
        }
        let mut url = self.repo_url(repo, &["issues"])?;
        {
            let mut query = url.query_pairs_mut();
            query.append_pair("state", state);
            if let Some(author) = &filter.author {
                query.append_pair("creator", author);
            }
            if let Some(assignee) = &filter.assignee {
                query.append_pair("assignee", assignee);
            }
            if !filter.labels.is_empty() {
                query.append_pair("labels", &filter.labels.join(","));
            }
        }
        let (raw, next): (Vec<RawIssue>, _) = self
            .http
            .get_page(url, filter.cursor.as_deref(), filter.per_page)
            .await?;
        // This endpoint lists pull requests too.
        Ok(Page {
            items: raw
                .into_iter()
                .filter(|i| i.pull_request.is_none())
                .map(Into::into)
                .collect(),
            next,
        })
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
            "labels": new.labels,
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
        let raw: Listing<RawLabel> = self.http.all(self.repo_url(repo, &["labels"])?).await?;
        Ok(raw.turn(labels))
    }

    async fn set_labels(
        &self,
        repo: &RepoRef,
        _: Subject,
        number: u64,
        names: &[String],
    ) -> Result<()> {
        let url = self.repo_url(repo, &["issues", &number.to_string(), "labels"])?;
        self.http
            .execute(Method::PUT, url, Some(&json!({ "labels": names })))
            .await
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
        let mut checks: Vec<Check> = combined.statuses.into_iter().map(Into::into).collect();
        let url = self.repo_url(repo, &["commits", sha, "check-runs"])?;
        match self
            .http
            .all_wrapped(url, |page: CheckRuns| page.check_runs)
            .await
        {
            Ok(runs) => checks.extend(runs.items.into_iter().map(|run| Check {
                state: ci_state(&run.status, run.conclusion.as_deref()),
                name: run.name,
                description: run.output.and_then(|o| non_empty(o.title)),
                url: run.html_url,
            })),
            // Fine-grained tokens may not read check runs.
            Err(ForgeError::Forbidden { .. } | ForgeError::NotFound { .. }) => {}
            Err(error) => return Err(error),
        }
        Ok(CommitStatus {
            state: CiState::aggregate(checks.iter().map(|c| c.state)),
            checks,
        })
    }

    async fn list_ci_runs(&self, repo: &RepoRef, filter: &RunFilter) -> Result<Page<CiRun>> {
        let mut url = self.repo_url(repo, &["actions", "runs"])?;
        if let Some(branch) = &filter.branch {
            url.query_pairs_mut().append_pair("branch", branch);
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
                state: ci_state(
                    r.status.as_deref().unwrap_or_default(),
                    r.conclusion.as_deref(),
                ),
                name: r.display_title.or(r.name).unwrap_or_default(),
                branch: r.head_branch,
                sha: r.head_sha,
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
        let jobs = self.http.all_wrapped(url, |page: Jobs| page.jobs).await?;
        Ok(jobs.map(|j| CiJob {
            id: j.id,
            run_id: j.run_id,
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
            RerunTarget::FailedJobs { run_id } => self.repo_url(
                repo,
                &["actions", "runs", &run_id.to_string(), "rerun-failed-jobs"],
            )?,
            RerunTarget::Job { job_id, .. } => {
                self.repo_url(repo, &["actions", "jobs", &job_id.to_string(), "rerun"])?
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
