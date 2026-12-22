//! Branches. Those that lose something can be undone.

use git_core::{
    branch::{
        self, BranchComparison, CreateBranchOptions, DeleteBranchOutcome, LocalChanges,
        SwitchOutcome, SwitchTarget,
    },
    refs::{self, LocalBranch, RemoteBranch},
    undo::{AtRisk, SnapshotRequest},
    validate::{BranchName, FullRefName, Revision},
};
use serde::Serialize;
use ts_rs::TS;

use super::State;
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BranchList {
    pub local: Vec<LocalBranch>,
    pub remote: Vec<RemoteBranch>,
}

#[tauri::command]
pub async fn branch_list(state: State<'_>, repo_id: RepoId) -> AppResult<BranchList> {
    state
        .read(&repo_id, "branch_list")
        .run(|git| async move {
            let lists = tokio::try_join!(refs::local_branches(&git), refs::remote_branches(&git));
            lists.map(|(local, remote)| BranchList { local, remote })
        })
        .await
}

/// Full names of the branches, local and remote, that `into` contains.
#[tauri::command]
pub async fn branch_list_merged(
    state: State<'_>,
    repo_id: RepoId,
    into: Revision,
) -> AppResult<Vec<String>> {
    state
        .read(&repo_id, "branch_list_merged")
        .run(|git| async move { refs::merged_branches(&git, &into).await })
        .await
}

/// The commits that each side has and not the other.
#[tauri::command]
pub async fn branch_compare(
    state: State<'_>,
    repo_id: RepoId,
    left: Revision,
    right: Revision,
) -> AppResult<BranchComparison> {
    state
        .read(&repo_id, "branch_compare")
        .run(|git| async move { branch::compare(&git, &left, &right).await })
        .await
}

/// Creates a branch without switching to it. `branch_switch` can create one too.
#[tauri::command]
pub async fn branch_create(
    state: State<'_>,
    repo_id: RepoId,
    name: BranchName,
    options: Option<CreateBranchOptions>,
) -> AppResult<()> {
    let options = options.unwrap_or_default();
    let mut job = state.write(&repo_id, "branch_create");
    if options.force {
        job = job.undoable(changing("branchCreate", &[&name]));
    }
    job.run(|git| async move { branch::create_branch(&git, &name, &options).await })
        .await
}

/// Checks out something else. The result can be `blocked`: ask what to do with the local changes.
#[tauri::command]
pub async fn branch_switch(
    state: State<'_>,
    repo_id: RepoId,
    target: SwitchTarget,
    changes: Option<LocalChanges>,
    op_id: Option<OpId>,
) -> AppResult<SwitchOutcome> {
    let changes = changes.unwrap_or_default();
    let (name, force) = match &target {
        SwitchTarget::Branch { name } | SwitchTarget::Orphan { name, .. } => (Some(name), false),
        SwitchTarget::NewBranch { name, force, .. } => (Some(name), *force),
        SwitchTarget::Detached { .. } => (None, false),
    };
    let at_risk = match changes {
        LocalChanges::Discard => Some(AtRisk::Checkout(destination(&target))),
        LocalChanges::Merge => Some(AtRisk::Tracked),
        _ => None,
    };
    let mut job = state.write(&repo_id, "branch_switch").op(op_id);
    if force || at_risk.is_some() {
        let mut request = SnapshotRequest::worktree("switch").at_risk(at_risk.unwrap_or_default());
        if let Some(name) = name {
            request = request.with_refs([name.full_ref()]).detail(name.as_str());
        }
        if matches!(changes, LocalChanges::Merge) {
            // Recent versions of git also keep there the changes that conflict.
            request = request.with_refs(["refs/stash"]);
        }
        job = job.undoable(request);
    }
    job.run(|git| async move { branch::switch(&git, &target, changes).await })
        .await
}

fn destination(target: &SwitchTarget) -> Revision {
    match target {
        SwitchTarget::Branch { name } => name.clone().into(),
        SwitchTarget::Detached { revision } => revision.clone(),
        SwitchTarget::NewBranch { start, .. } | SwitchTarget::Orphan { start, .. } => {
            start.clone().unwrap_or_else(Revision::head)
        }
    }
}

#[tauri::command]
pub async fn branch_rename(
    state: State<'_>,
    repo_id: RepoId,
    from: BranchName,
    to: BranchName,
    force: bool,
) -> AppResult<()> {
    let mut job = state.write(&repo_id, "branch_rename");
    if force {
        job = job.undoable(changing("branchRename", &[&to, &from]));
    }
    job.run(|git| async move { branch::rename_branch(&git, &from, &to, force).await })
        .await
}

/// The result can be `notMerged`: ask, then call again with `force`.
#[tauri::command]
pub async fn branch_delete(
    state: State<'_>,
    repo_id: RepoId,
    name: BranchName,
    force: bool,
) -> AppResult<DeleteBranchOutcome> {
    state
        .write(&repo_id, "branch_delete")
        .undoable(changing("branchDelete", &[&name]))
        .run(|git| async move { branch::delete_branch(&git, &name, force).await })
        .await
}

/// `upstream` is a full name, such as `refs/remotes/origin/main`. `null` removes it.
#[tauri::command]
pub async fn branch_set_upstream(
    state: State<'_>,
    repo_id: RepoId,
    name: BranchName,
    upstream: Option<FullRefName>,
) -> AppResult<()> {
    state
        .write(&repo_id, "branch_set_upstream")
        .run(|git| async move { branch::set_upstream(&git, &name, upstream.as_ref()).await })
        .await
}

#[tauri::command]
pub async fn branch_description(
    state: State<'_>,
    repo_id: RepoId,
    name: BranchName,
) -> AppResult<Option<String>> {
    state
        .read(&repo_id, "branch_description")
        .run(|git| async move { branch::description(&git, &name).await })
        .await
}

/// `null` removes it.
#[tauri::command]
pub async fn branch_set_description(
    state: State<'_>,
    repo_id: RepoId,
    name: BranchName,
    description: Option<String>,
) -> AppResult<()> {
    state
        .write(&repo_id, "branch_set_description")
        .run(
            |git| async move { branch::set_description(&git, &name, description.as_deref()).await },
        )
        .await
}

/// The first name is the one shown in the history.
fn changing(operation: &str, names: &[&BranchName]) -> SnapshotRequest {
    let request = SnapshotRequest::refs(operation, names.iter().map(|name| name.full_ref()));
    match names.first() {
        Some(name) => request.detail(name.as_str()),
        None => request,
    }
}
