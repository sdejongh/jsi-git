//! Sparse checkout, partial clones and shallow histories.

use git_core::{
    sparse::{
        self, BackfillOptions, CloneExtent, Deepen, SparseFolder, SparseOptions, SparsePreview,
        SparseState,
    },
    validate::RemoteName,
};

use super::{State, require_confirmation};
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
    prompt::binding::Reach,
};

#[tauri::command]
pub async fn sparse_state(state: State<'_>, repo_id: RepoId) -> AppResult<SparseState> {
    state
        .read(&repo_id, "sparse_state")
        .run(|git| async move { sparse::state(&git).await })
        .await
}

/// The directories to choose from, those left out included.
#[tauri::command]
pub async fn sparse_folders(state: State<'_>, repo_id: RepoId) -> AppResult<Vec<SparseFolder>> {
    state
        .read(&repo_id, "sparse_folders")
        .run(|git| async move { sparse::folders(&git).await })
        .await
}

/// What `sparse_set` would do.
#[tauri::command]
pub async fn sparse_preview(
    state: State<'_>,
    repo_id: RepoId,
    entries: Vec<String>,
    options: Option<SparseOptions>,
) -> AppResult<SparsePreview> {
    let options = options.unwrap_or_default();
    state
        .read(&repo_id, "sparse_preview")
        .run(|git| async move { sparse::preview(&git, &entries, &options).await })
        .await
}

/// Whether the clone is shallow or partial.
#[tauri::command]
pub async fn sparse_clone_extent(state: State<'_>, repo_id: RepoId) -> AppResult<CloneExtent> {
    state
        .read(&repo_id, "sparse_clone_extent")
        .run(|git| async move { sparse::clone_extent(&git).await })
        .await
}

/// In cone mode, git deletes the ignored files of the directories that leave, and no restore point
/// covers them: needs `confirmed` when there are some.
async fn require_no_loss(
    state: &State<'_>,
    repo_id: &RepoId,
    entries: Option<Vec<String>>,
    is_added: bool,
    confirmed: Option<bool>,
) -> AppResult<()> {
    if confirmed == Some(true) {
        return Ok(());
    }
    let ignored = state
        .read(repo_id, "sparse_preview")
        .run(|git| async move {
            let mut all = entries.unwrap_or_default();
            if is_added {
                let current = sparse::state(&git).await?;
                if !current.enabled || !current.cone {
                    return Ok(Vec::new());
                }
                all.extend(current.patterns);
            }
            let preview = sparse::preview(&git, &all, &SparseOptions::default()).await?;
            Ok(preview.ignored)
        })
        .await?;
    if ignored.is_empty() {
        return Ok(());
    }
    require_confirmation(confirmed, "deleting ignored files")
}

/// Keeps only these directories or patterns in the worktree. Changed files stay. Needs `confirmed`
/// if `sparse_preview` lists ignored files, which are deleted.
#[tauri::command]
pub async fn sparse_set(
    state: State<'_>,
    repo_id: RepoId,
    entries: Vec<String>,
    options: Option<SparseOptions>,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let options = options.unwrap_or_default();
    if !options.patterns {
        require_no_loss(&state, &repo_id, Some(entries.clone()), false, confirmed).await?;
    }
    state
        .write(&repo_id, "sparse_set")
        .op(op_id)
        .run(|git| async move { sparse::set(&git, &entries, &options).await })
        .await
}

/// Needs `confirmed` in the same case as `sparse_set`.
#[tauri::command]
pub async fn sparse_add(
    state: State<'_>,
    repo_id: RepoId,
    entries: Vec<String>,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    require_no_loss(&state, &repo_id, Some(entries.clone()), true, confirmed).await?;
    state
        .write(&repo_id, "sparse_add")
        .op(op_id)
        .run(|git| async move { sparse::add(&git, &entries).await })
        .await
}

/// Needs `confirmed` in the same case as `sparse_set`.
#[tauri::command]
pub async fn sparse_reapply(
    state: State<'_>,
    repo_id: RepoId,
    sparse_index: Option<bool>,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    require_no_loss(&state, &repo_id, None, true, confirmed).await?;
    state
        .write(&repo_id, "sparse_reapply")
        .op(op_id)
        .run(|git| async move { sparse::reapply(&git, sparse_index).await })
        .await
}

#[tauri::command]
pub async fn sparse_disable(
    state: State<'_>,
    repo_id: RepoId,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "sparse_disable")
        .op(op_id)
        .run(|git| async move { sparse::disable(&git).await })
        .await
}

/// Downloads the objects a partial clone lacks.
#[tauri::command]
pub async fn sparse_backfill(
    state: State<'_>,
    repo_id: RepoId,
    options: Option<BackfillOptions>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "sparse_backfill")
        .op(op_id)
        .run(|git| async move { sparse::backfill(&git, &options).await })
        .await
}

/// Fetches more history of a shallow clone.
#[tauri::command]
pub async fn sparse_deepen(
    state: State<'_>,
    repo_id: RepoId,
    remote: Option<RemoteName>,
    amount: Deepen,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "sparse_deepen")
        .reaching(Reach::remote(remote.as_ref()))
        .op(op_id)
        .run(|git| async move { sparse::deepen(&git, remote.as_ref(), &amount).await })
        .await
}
