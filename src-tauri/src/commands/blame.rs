use git_core::{
    RepoPath,
    blame::{self, Blame, BlameOptions},
};

use super::State;
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
};

/// Who last changed each line of a file.
#[tauri::command]
pub async fn blame_file(
    state: State<'_>,
    repo_id: RepoId,
    path: RepoPath,
    options: Option<BlameOptions>,
    op_id: Option<OpId>,
) -> AppResult<Blame> {
    let options = options.unwrap_or_default();
    state
        .read(&repo_id, "blame_file")
        .op(op_id)
        .run(|git| async move { blame::blame(&git, &path, &options).await })
        .await
}
