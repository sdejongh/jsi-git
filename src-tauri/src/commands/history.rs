use git_core::{
    RepoPath,
    history::{
        self, AuthorStatistics, CherryCommit, CommitSignature, DescribeOptions, FileHistoryOptions,
        FileHistoryPage, LineRange, LineRevision, ShortlogOptions,
    },
    log::{self, CommitDetail, LogQuery, LogRow},
    validate::Revision,
};
use serde::Serialize;
use ts_rs::TS;

use super::State;
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
    state::AppState,
};

const MAX_ROWS: usize = 5000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct HistoryPage {
    pub rows: Vec<LogRow>,
    /// Give it back to read the next page. `null` on the last one.
    pub next: Option<String>,
}

/// Reads commits. `query` is only used without a cursor, which remembers the first one. An old
/// cursor fails with `staleDiff`: read again from the start.
#[tauri::command]
pub async fn history_page(
    state: State<'_>,
    repo_id: RepoId,
    query: Option<LogQuery>,
    cursor: Option<String>,
    limit: Option<usize>,
    op_id: Option<OpId>,
) -> AppResult<HistoryPage> {
    page(&state, &repo_id, query, cursor, limit, op_id).await
}

pub async fn page(
    state: &AppState,
    repo_id: &RepoId,
    query: Option<LogQuery>,
    cursor: Option<String>,
    limit: Option<usize>,
    op_id: Option<OpId>,
) -> AppResult<HistoryPage> {
    let (query, cursor) = match cursor {
        Some(token) => {
            let (query, cursor) = state.cursor(repo_id, &token)?;
            (query, Some(cursor))
        }
        None => (query.unwrap_or_default(), None),
    };
    let limit = limit.unwrap_or(200).clamp(1, MAX_ROWS);
    let page = state
        .read(repo_id, "history_page")
        .op(op_id)
        .run(|git| {
            let query = query.clone();
            async move { log::page(&git, &query, cursor, limit).await }
        })
        .await?;
    Ok(HistoryPage {
        rows: page.rows,
        next: page
            .next
            .map(|cursor| state.save_cursor(repo_id, query, cursor)),
    })
}

#[tauri::command]
pub async fn history_commit(
    state: State<'_>,
    repo_id: RepoId,
    revision: Revision,
) -> AppResult<CommitDetail> {
    state
        .read(&repo_id, "history_commit")
        .run(|git| async move { log::commit(&git, &revision).await })
        .await
}

/// The commits that changed a file, following its renames.
#[tauri::command]
pub async fn history_file(
    state: State<'_>,
    repo_id: RepoId,
    path: RepoPath,
    options: Option<FileHistoryOptions>,
    op_id: Option<OpId>,
) -> AppResult<FileHistoryPage> {
    let options = options.unwrap_or_default();
    state
        .read(&repo_id, "history_file")
        .op(op_id)
        .run(|git| async move { history::file_history(&git, &path, &options).await })
        .await
}

/// The commits that changed some lines of a file.
#[tauri::command]
pub async fn history_lines(
    state: State<'_>,
    repo_id: RepoId,
    path: RepoPath,
    range: LineRange,
    revision: Option<Revision>,
    limit: Option<u32>,
    op_id: Option<OpId>,
) -> AppResult<Vec<LineRevision>> {
    state
        .read(&repo_id, "history_lines")
        .op(op_id)
        .run(|git| async move {
            history::line_history(&git, &path, &range, revision.as_ref(), limit).await
        })
        .await
}

#[tauri::command]
pub async fn history_signatures(
    state: State<'_>,
    repo_id: RepoId,
    revisions: Vec<Revision>,
    op_id: Option<OpId>,
) -> AppResult<Vec<CommitSignature>> {
    state
        .read(&repo_id, "history_signatures")
        .op(op_id)
        .run(|git| async move { history::signatures(&git, &revisions).await })
        .await
}

/// Number of commits per person.
#[tauri::command]
pub async fn history_shortlog(
    state: State<'_>,
    repo_id: RepoId,
    options: Option<ShortlogOptions>,
    op_id: Option<OpId>,
) -> AppResult<Vec<AuthorStatistics>> {
    let options = options.unwrap_or_default();
    state
        .read(&repo_id, "history_shortlog")
        .op(op_id)
        .run(|git| async move { history::shortlog(&git, &options).await })
        .await
}

#[tauri::command]
pub async fn history_describe(
    state: State<'_>,
    repo_id: RepoId,
    revision: Option<Revision>,
    options: Option<DescribeOptions>,
) -> AppResult<Option<String>> {
    let options = options.unwrap_or_default();
    state
        .read(&repo_id, "history_describe")
        .run(|git| async move { history::describe(&git, revision.as_ref(), &options).await })
        .await
}

#[tauri::command]
pub async fn history_name_rev(
    state: State<'_>,
    repo_id: RepoId,
    revision: Revision,
) -> AppResult<Option<String>> {
    state
        .read(&repo_id, "history_name_rev")
        .run(|git| async move { history::name_rev(&git, &revision).await })
        .await
}

/// The commits of `head` that `upstream` lacks, telling which have an equivalent there.
#[tauri::command]
pub async fn history_cherry(
    state: State<'_>,
    repo_id: RepoId,
    upstream: Revision,
    head: Revision,
    limit: Option<Revision>,
    op_id: Option<OpId>,
) -> AppResult<Vec<CherryCommit>> {
    state
        .read(&repo_id, "history_cherry")
        .op(op_id)
        .run(|git| async move { history::cherry(&git, &upstream, &head, limit.as_ref()).await })
        .await
}
