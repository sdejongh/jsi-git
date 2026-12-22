use git_core::{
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
