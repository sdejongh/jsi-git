use git_core::search::{self, SearchQuery, SearchResults};

use super::State;
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
};

/// Finds lines of files matching a pattern.
#[tauri::command]
pub async fn search_grep(
    state: State<'_>,
    repo_id: RepoId,
    query: SearchQuery,
    op_id: Option<OpId>,
) -> AppResult<SearchResults> {
    state
        .read(&repo_id, "search_grep")
        .op(op_id)
        .run(|git| async move { search::search(&git, &query).await })
        .await
}
