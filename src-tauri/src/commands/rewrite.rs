//! Rewriting history. Planning changes nothing; executing can be undone; purging cannot.

use std::path::{Path, PathBuf};

use git_core::{
    rewrite::{
        self, PlanResult, PurgeImpact, PurgeOutcome, Rewrite, RewriteOptions, RewritePlan,
        RewriteResult,
    },
    undo::SnapshotRequest,
    validate::Revision,
    worktree,
};

use super::{State, require_confirmation};
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
};

#[tauri::command]
pub async fn rewrite_plan(
    state: State<'_>,
    repo_id: RepoId,
    rewrite: Rewrite,
    options: Option<RewriteOptions>,
    op_id: Option<OpId>,
) -> AppResult<PlanResult> {
    let options = options.unwrap_or_default();
    state
        .read(&repo_id, "rewrite_plan")
        .op(op_id)
        .run(|git| async move { rewrite::plan(&git, &rewrite, &options).await })
        .await
}

/// Does what was planned with the same `rewrite` and `options`. Undo moves the refs back. Other
/// worktrees whose files change get a restore point of their own: undo there too.
#[tauri::command]
pub async fn rewrite_execute(
    state: State<'_>,
    repo_id: RepoId,
    rewrite: Rewrite,
    options: Option<RewriteOptions>,
    plan: RewritePlan,
    op_id: Option<OpId>,
) -> AppResult<RewriteResult> {
    let options = options.unwrap_or_default();
    // Only those that the repository has: the plan comes from the page.
    let worktrees = state
        .read(&repo_id, "rewrite_execute")
        .run(|git| async move { worktree::list(&git).await })
        .await?;
    let others: Vec<(PathBuf, SnapshotRequest)> = plan
        .worktrees
        .iter()
        // Also a detached HEAD that moves without any file changing.
        .filter(|planned| !planned.is_current && !planned.is_missing)
        .filter(|planned| planned.content_changed || planned.branch.is_none())
        .filter_map(|planned| {
            worktrees
                .iter()
                .find(|known| known.path.as_path() == Path::new(&planned.path))
        })
        .map(|known| {
            let path = known.path.as_path().to_owned();
            (path, SnapshotRequest::worktree("rewrite"))
        })
        .collect();
    let refs = plan
        .refs
        .iter()
        .map(|rewritten| rewritten.name.clone())
        // A detached HEAD is recorded anyway.
        .filter(|name| name.starts_with("refs/"));
    let request = if state.is_bare(&repo_id)? {
        SnapshotRequest::refs("rewrite", refs)
    } else {
        SnapshotRequest::worktree("rewrite").with_refs(refs)
    };
    state
        .write(&repo_id, "rewrite_execute")
        .op(op_id)
        .undoable(request)
        .undoable_in(others)
        .run_undoable_if(
            |result| matches!(result, RewriteResult::Done { .. }),
            |git| async move { Ok(rewrite::execute(&git, &rewrite, &options, &plan).await?) },
        )
        .await
}

/// What `rewrite_purge` would destroy, for the confirmation.
#[tauri::command]
pub async fn rewrite_purge_impact(
    state: State<'_>,
    repo_id: RepoId,
    old: Vec<Revision>,
) -> AppResult<PurgeImpact> {
    state
        .read(&repo_id, "rewrite_purge_impact")
        .run(|git| async move { rewrite::purge_impact(&git, &old).await })
        .await
}

/// Destroys for good the objects nothing uses, **and all restore points**. Fails with
/// `confirmationRequired` without `confirmed`.
#[tauri::command]
pub async fn rewrite_purge(
    state: State<'_>,
    repo_id: RepoId,
    old: Vec<Revision>,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<PurgeOutcome> {
    require_confirmation(confirmed, "purging")?;
    state
        .write(&repo_id, "rewrite_purge")
        .op(op_id)
        .run(|git| async move { rewrite::purge(&git, &old).await })
        .await
}
