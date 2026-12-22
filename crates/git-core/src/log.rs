//! History: pages of commits with their graph, and the detail of one commit.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, Result},
    graph::{GraphRow, GraphState},
    parse::Fields,
    path::RepoPath,
    refs::parse_records,
    repo,
    runner::{Cmd, Git},
    text,
    validate::{Revision, no_nul},
};

/// Author or committer. Names are corrected by the `.mailmap` of the repository.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Person {
    pub name: String,
    pub email: String,
    /// Seconds since the Unix epoch.
    pub time: i64,
    /// Time zone of the person, in minutes east of UTC.
    pub utc_offset: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum RefLabelKind {
    /// HEAD itself, when detached.
    Head,
    LocalBranch,
    RemoteBranch,
    Tag,
}

/// A ref that points to a commit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RefLabel {
    pub kind: RefLabelKind,
    /// Short name, such as `main`, `origin/main` or `v1.0`.
    pub name: String,
    pub full_name: String,
    /// Whether this is the current branch, or the detached HEAD.
    pub is_head: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Commit {
    pub oid: String,
    pub parents: Vec<String>,
    pub author: Person,
    pub committer: Person,
    pub subject: String,
    pub refs: Vec<RefLabel>,
}

/// Where the history starts from.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(export)]
pub enum LogScope {
    /// HEAD, all branches, local and remote, and all tags.
    #[default]
    All,
    Head,
    /// Commits reachable from `include` but not from `exclude`.
    Revisions {
        include: Vec<Revision>,
        #[serde(default)]
        exclude: Vec<Revision>,
    },
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum LogOrder {
    /// Keeps the commits of a branch together. Needs fewer lanes.
    #[default]
    Topological,
    /// By date, though never a parent before its children.
    Date,
}

/// Finds the commits that change some content.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", content = "text", rename_all = "camelCase")]
#[ts(export)]
pub enum ContentFilter {
    /// `-S`: the number of occurrences of the text changes.
    Occurrences(String),
    /// `-G`: an added or removed line matches the regular expression.
    ChangedLines(String),
}

/// All conditions must hold. Text is searched anywhere, as is and ignoring case, by default.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct LogFilter {
    /// In the name or the email.
    pub author: Option<String>,
    pub committer: Option<String>,
    pub message: Option<String>,
    pub content: Option<ContentFilter>,
    /// Commit date, in seconds since the Unix epoch.
    pub since: Option<i64>,
    pub until: Option<i64>,
    /// Files or directories.
    #[ts(as = "Option<_>", optional)]
    pub paths: Vec<RepoPath>,
    /// `true` for merges only, `false` for no merges.
    pub merges: Option<bool>,
    /// Follows only the first parent of merges.
    #[ts(as = "Option<_>", optional)]
    pub first_parent: bool,
    /// Whether the author, committer and message are extended regular expressions.
    #[ts(as = "Option<_>", optional)]
    pub regex: bool,
    #[ts(as = "Option<_>", optional)]
    pub case_sensitive: bool,
}

impl LogFilter {
    /// Whether the parents of a listed commit are listed too, without which there is no graph.
    fn keeps_graph(&self) -> bool {
        let without_first_parent = Self {
            first_parent: false,
            regex: false,
            case_sensitive: false,
            ..self.clone()
        };
        without_first_parent == Self::default()
    }

    fn apply(&self, mut cmd: Cmd) -> Result<Cmd> {
        for (option, value) in [
            ("--author=", &self.author),
            ("--committer=", &self.committer),
            ("--grep=", &self.message),
        ] {
            if let Some(value) = value {
                cmd = cmd.arg(format!("{option}{}", no_nul("the filter", value)?));
            }
        }
        cmd = match &self.content {
            Some(ContentFilter::Occurrences(text)) => {
                cmd.arg(format!("-S{}", no_nul("the filter", text)?))
            }
            Some(ContentFilter::ChangedLines(regex)) => {
                cmd.arg(format!("-G{}", no_nul("the filter", regex)?))
            }
            None => cmd,
        };
        Ok(cmd
            .opt("--since=@", self.since)
            .opt("--until=@", self.until)
            .arg(if self.regex {
                "--extended-regexp"
            } else {
                "--fixed-strings"
            })
            .arg_if(!self.case_sensitive, "--regexp-ignore-case")
            .arg_if(self.first_parent, "--first-parent")
            .arg_if(self.merges == Some(true), "--merges")
            .arg_if(self.merges == Some(false), "--no-merges"))
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct LogQuery {
    #[ts(as = "Option<_>", optional)]
    pub scope: LogScope,
    #[ts(as = "Option<_>", optional)]
    pub order: LogOrder,
    #[ts(as = "Option<_>", optional)]
    pub filter: LogFilter,
}

/// Where the next page starts.
///
/// It holds the commits the history started from, so that a branch that moves between two pages
/// does not shift the following ones. With thousands of refs it is large: better kept by the host
/// than sent to the UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LogCursor {
    include: Vec<String>,
    exclude: Vec<String>,
    skip: usize,
    graph: GraphState,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LogRow {
    pub commit: Commit,
    /// `None` if the filter hides commits, which leaves nothing meaningful to draw.
    pub graph: Option<GraphRow>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LogPage {
    pub rows: Vec<LogRow>,
    /// `None` on the last page.
    pub next: Option<LogCursor>,
}

pub(crate) const COMMIT_FORMAT: &str =
    "%H%x00%P%x00%aN%x00%aE%x00%ad%x00%cN%x00%cE%x00%cd%x00%D%x00%s";

/// Reads at most `limit` commits. Give the same query with the cursor of the previous page.
pub async fn page(
    git: &Git,
    query: &LogQuery,
    cursor: Option<LogCursor>,
    limit: usize,
) -> Result<LogPage> {
    let mut cursor = match cursor {
        Some(cursor) => cursor,
        None => start(git, &query.scope).await?,
    };
    if cursor.include.is_empty() {
        return Ok(LogPage {
            rows: Vec::new(),
            next: None,
        });
    }

    // Git applies `--skip` before a filter on content, so those pages are cut here instead.
    let skip_here = if query.filter.content.is_some() {
        cursor.skip
    } else {
        0
    };
    // One more commit tells whether there is another page.
    let count = skip_here + limit + 1;
    let cmd = commit_log(git)
        .arg(match query.order {
            LogOrder::Topological => "--topo-order",
            LogOrder::Date => "--date-order",
        })
        .arg(format!("--max-count={count}"))
        .arg_if(
            skip_here == 0 && cursor.skip > 0,
            format!("--skip={}", cursor.skip),
        );
    let mut cmd = query.filter.apply(cmd)?.arg("--stdin").stdin(
        cursor
            .include
            .iter()
            .map(|oid| format!("{oid}\n"))
            .chain(cursor.exclude.iter().map(|oid| format!("^{oid}\n")))
            .collect::<String>(),
    );
    if !query.filter.paths.is_empty() {
        cmd = cmd.paths(&query.filter.paths);
    }
    let output = cmd.run().await?;

    let mut commits = parse_commits(output.nul_fields())?;
    commits.drain(..skip_here.min(commits.len()));
    let has_more = commits.len() > limit;
    commits.truncate(limit);
    cursor.skip += commits.len();

    let has_graph = query.filter.keeps_graph();
    let rows = commits
        .into_iter()
        .map(|commit| {
            let shown = if query.filter.first_parent {
                &commit.parents[..commit.parents.len().min(1)]
            } else {
                &commit.parents
            };
            let graph = has_graph.then(|| cursor.graph.push(&commit.oid, shown));
            LogRow { commit, graph }
        })
        .collect();
    Ok(LogPage {
        rows,
        next: has_more.then_some(cursor),
    })
}

/// Resolves the revisions of a scope.
async fn start(git: &Git, scope: &LogScope) -> Result<LogCursor> {
    let resolve_all = async |revisions: &[Revision]| {
        let mut oids = Vec::with_capacity(revisions.len());
        for revision in revisions {
            oids.push(repo::resolve(git, revision).await?);
        }
        Ok::<_, GitError>(oids)
    };
    let head = async || {
        let head = repo::try_resolve(git, &Revision::head()).await?;
        Ok::<Vec<String>, GitError>(head.into_iter().collect())
    };
    let (mut include, exclude) = match scope {
        LogScope::Head => (head().await?, Vec::new()),
        LogScope::Revisions { include, exclude } => {
            (resolve_all(include).await?, resolve_all(exclude).await?)
        }
        LogScope::All => {
            let mut tips = head().await?;
            tips.extend(ref_tips(git).await?);
            (tips, Vec::new())
        }
    };
    include.sort_unstable();
    include.dedup();
    Ok(LogCursor {
        include,
        exclude,
        skip: 0,
        graph: GraphState::default(),
    })
}

/// The commits that branches and tags lead to.
async fn ref_tips(git: &Git) -> Result<Vec<String>> {
    let output = git
        .read("for-each-ref")
        .args([
            "--format=%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)%00",
            "refs/heads",
            "refs/remotes",
            "refs/tags",
        ])
        .run()
        .await?;
    let tips = parse_records(&output, |oid, fields| {
        let kind = fields.next()?;
        let (target, target_kind) = (fields.next()?, fields.next()?);
        Ok(match (kind, target_kind) {
            (b"commit", _) => Some(text::lossy(oid)),
            // Before git 2.45 a tag of a tag is not followed to the end. `log` accepts it as is.
            (_, b"commit" | b"tag") => Some(text::lossy(target)),
            // Tags of files and trees have no history.
            _ => None,
        })
    })?;
    Ok(tips.into_iter().flatten().collect())
}

/// Commits with their whole message, in no particular order and without duplicates.
pub(crate) async fn with_messages(
    git: &Git,
    ids: impl IntoIterator<Item = &str>,
) -> Result<Vec<(Commit, String)>> {
    let ids: String = ids.into_iter().map(|id| format!("{id}\n")).collect();
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let output = commit_log(git)
        .arg(format!("--format={COMMIT_FORMAT}%x00%B"))
        .args(["--no-walk=unsorted", "--stdin"])
        .stdin(ids)
        .run()
        .await?;
    let mut fields = Fields::new("the commits", output.nul_fields());
    let mut commits = Vec::new();
    while let Some(oid) = fields.maybe_next() {
        let commit = parse_commit(oid, &mut fields)?;
        commits.push((commit, text::lossy(fields.next()?)));
    }
    Ok(commits)
}

/// A `log` command printing records for [`parse_commits`], whatever the user's configuration.
pub(crate) fn commit_log(git: &Git) -> Cmd {
    git.read("log")
        .args(["-z", "--date=raw", "--decorate=full", "--encoding=UTF-8"])
        // Naming what to show overrides `log.excludeDecoration` and leaves the restore points out.
        .args(
            ["HEAD", "refs/heads/", "refs/remotes/", "refs/tags/"]
                .map(|p| format!("--decorate-refs={p}")),
        )
        .arg(format!("--format={COMMIT_FORMAT}"))
}

fn parse_commits<'a>(fields: impl Iterator<Item = &'a [u8]>) -> Result<Vec<Commit>> {
    let mut fields = Fields::new("the history", fields);
    let mut commits = Vec::new();
    while let Some(oid) = fields.maybe_next() {
        commits.push(parse_commit(oid, &mut fields)?);
    }
    Ok(commits)
}

pub(crate) fn parse_commit<'a>(
    oid: &[u8],
    fields: &mut Fields<'a, impl Iterator<Item = &'a [u8]>>,
) -> Result<Commit> {
    Ok(Commit {
        oid: text::lossy(oid),
        parents: fields
            .next_str()?
            .split_whitespace()
            .map(str::to_owned)
            .collect(),
        author: parse_person(fields)?,
        committer: parse_person(fields)?,
        refs: parse_labels(&text::escape(fields.next()?)),
        subject: text::lossy(fields.next()?),
    })
}

fn parse_person<'a>(fields: &mut Fields<'a, impl Iterator<Item = &'a [u8]>>) -> Result<Person> {
    let name = text::lossy(fields.next()?);
    let email = text::lossy(fields.next()?);
    // `<seconds> <+hhmm>`. Broken commits exist in old repositories: show them anyway.
    let date = text::lossy(fields.next()?);
    let (time, zone) = date.split_once(' ').unwrap_or((&date, "+0000"));
    let zone: i32 = zone.parse().unwrap_or(0);
    Ok(Person {
        name,
        email,
        time: time.parse().unwrap_or(0),
        utc_offset: zone / 100 * 60 + zone % 100,
    })
}

/// Parses `%D` with full names: `HEAD -> refs/heads/main, tag: refs/tags/v1, refs/heads/x`. The
/// separators contain a space, which ref names cannot.
fn parse_labels(decoration: &str) -> Vec<RefLabel> {
    decoration
        .split(", ")
        .filter(|item| !item.is_empty())
        .filter_map(|item| {
            let (is_head, item) = match item.strip_prefix("HEAD -> ") {
                Some(rest) => (true, rest),
                None => (item == "HEAD", item),
            };
            let full_name = item.strip_prefix("tag: ").unwrap_or(item);
            let (kind, name) = if full_name == "HEAD" {
                (RefLabelKind::Head, full_name)
            } else if let Some(name) = full_name.strip_prefix("refs/heads/") {
                (RefLabelKind::LocalBranch, name)
            } else if let Some(name) = full_name.strip_prefix("refs/remotes/") {
                (RefLabelKind::RemoteBranch, name)
            } else {
                (RefLabelKind::Tag, full_name.strip_prefix("refs/tags/")?)
            };
            // `origin/HEAD` always accompanies the default branch.
            if kind == RefLabelKind::RemoteBranch && name.ends_with("/HEAD") {
                return None;
            }
            Some(RefLabel {
                kind,
                name: name.to_owned(),
                full_name: full_name.to_owned(),
                is_head,
            })
        })
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Trailer {
    /// Such as `Co-authored-by`.
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CommitDetail {
    pub commit: Commit,
    /// The message after the subject, trailers included.
    pub body: String,
    pub trailers: Vec<Trailer>,
}

/// Everything about one commit except its changes, which [`crate::diff::files`] lists.
pub async fn commit(git: &Git, revision: &Revision) -> Result<CommitDetail> {
    let format = format!(
        "--format={COMMIT_FORMAT}%x00%b%x00\
         %(trailers:only=true,unfold=true,key_value_separator=%x1f,separator=%x1e)"
    );
    let output = commit_log(git)
        .args([format.as_str(), "--no-walk", "--max-count=1"])
        .rev(revision.peeled())
        .paths([])
        .run()
        .await?;
    let mut fields = Fields::new("a commit", output.nul_fields());
    let oid = fields.next()?;
    let commit = parse_commit(oid, &mut fields)?;
    let body = text::lossy(fields.next()?).trim_end().to_owned();
    let trailers = text::lossy(fields.next()?)
        .trim_end()
        .split('\u{1e}')
        .filter_map(|trailer| trailer.split_once('\u{1f}'))
        .map(|(key, value)| Trailer {
            key: key.to_owned(),
            value: value.to_owned(),
        })
        .collect();
    Ok(CommitDetail {
        commit,
        body,
        trailers,
    })
}
