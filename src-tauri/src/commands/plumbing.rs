//! The internals: objects, refs, the index, the storage of refs.

use git_core::{
    RepoPath,
    plumbing::{
        self, ExpectedRef, IndexEntry, InspectedRef, ObjectDetail, RefPattern, RevisionEvaluation,
        SymbolicRefName,
    },
    repo::RefFormat,
    undo::SnapshotRequest,
    validate::{FullRefName, Revision},
};

use super::{State, require_confirmation};
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
    state::AppState,
};

#[tauri::command]
pub async fn plumbing_object(
    state: State<'_>,
    repo_id: RepoId,
    revision: Revision,
) -> AppResult<ObjectDetail> {
    state
        .read(&repo_id, "plumbing_object")
        .run(|git| async move { plumbing::object(&git, &revision).await })
        .await
}

/// The raw text of an object, to edit it with `replace_edit`.
#[tauri::command]
pub async fn plumbing_object_text(
    state: State<'_>,
    repo_id: RepoId,
    revision: Revision,
) -> AppResult<String> {
    state
        .read(&repo_id, "plumbing_object_text")
        .run(|git| async move { plumbing::object_text(&git, &revision).await })
        .await
}

#[tauri::command]
pub async fn plumbing_evaluate(
    state: State<'_>,
    repo_id: RepoId,
    revision: Revision,
) -> AppResult<RevisionEvaluation> {
    state
        .read(&repo_id, "plumbing_evaluate")
        .run(|git| async move { plumbing::evaluate(&git, &revision).await })
        .await
}

#[tauri::command]
pub async fn plumbing_refs(
    state: State<'_>,
    repo_id: RepoId,
    patterns: Vec<RefPattern>,
) -> AppResult<Vec<InspectedRef>> {
    state
        .read(&repo_id, "plumbing_refs")
        .run(|git| async move { plumbing::refs(&git, &patterns).await })
        .await
}

#[tauri::command]
pub async fn plumbing_index_entries(
    state: State<'_>,
    repo_id: RepoId,
    paths: Vec<RepoPath>,
) -> AppResult<Vec<IndexEntry>> {
    state
        .read(&repo_id, "plumbing_index_entries")
        .run(|git| async move { plumbing::index_entries(&git, &paths).await })
        .await
}

fn changing(operation: &str, name: &str) -> SnapshotRequest {
    // HEAD is always recorded.
    let refs = name.starts_with("refs/").then(|| name.to_owned());
    SnapshotRequest::refs(operation, refs).detail(name)
}

/// Restore points do not record symbolic refs, except HEAD: changing another one needs
/// `confirmed`.
async fn confirm_symbolic(
    state: &AppState,
    repo_id: &RepoId,
    name: &str,
    confirmed: Option<bool>,
) -> AppResult<()> {
    if name == "HEAD" || confirmed == Some(true) {
        return Ok(());
    }
    let name = SymbolicRefName::new(name)?;
    let target = state
        .read(repo_id, "plumbing_symbolic_ref")
        .run(|git| async move { plumbing::symbolic_ref(&git, &name).await })
        .await?;
    match target {
        Some(_) => require_confirmation(confirmed, "changing a symbolic ref"),
        None => Ok(()),
    }
}

/// Points a ref at an object; can be undone.
#[tauri::command]
pub async fn plumbing_update_ref(
    state: State<'_>,
    repo_id: RepoId,
    name: FullRefName,
    target: Revision,
    expected: Option<ExpectedRef>,
    message: Option<String>,
    confirmed: Option<bool>,
) -> AppResult<()> {
    confirm_symbolic(&state, &repo_id, name.as_str(), confirmed).await?;
    let expected = expected.unwrap_or(ExpectedRef::Any);
    state
        .write(&repo_id, "plumbing_update_ref")
        .undoable(changing("updateRef", name.as_str()))
        .run(|git| async move {
            plumbing::update_ref(&git, &name, &target, &expected, message.as_deref()).await
        })
        .await
}

#[tauri::command]
pub async fn plumbing_delete_ref(
    state: State<'_>,
    repo_id: RepoId,
    name: FullRefName,
    expected: Option<Revision>,
    confirmed: Option<bool>,
) -> AppResult<()> {
    confirm_symbolic(&state, &repo_id, name.as_str(), confirmed).await?;
    state
        .write(&repo_id, "plumbing_delete_ref")
        .undoable(changing("deleteRef", name.as_str()))
        .run(|git| async move { plumbing::delete_ref(&git, &name, expected.as_ref()).await })
        .await
}

#[tauri::command]
pub async fn plumbing_symbolic_ref(
    state: State<'_>,
    repo_id: RepoId,
    name: SymbolicRefName,
) -> AppResult<Option<String>> {
    state
        .read(&repo_id, "plumbing_symbolic_ref")
        .run(|git| async move { plumbing::symbolic_ref(&git, &name).await })
        .await
}

/// `HEAD` can be undone; another symbolic ref needs `confirmed`.
#[tauri::command]
pub async fn plumbing_set_symbolic_ref(
    state: State<'_>,
    repo_id: RepoId,
    name: SymbolicRefName,
    target: FullRefName,
    confirmed: Option<bool>,
) -> AppResult<()> {
    confirm_symbolic(&state, &repo_id, name.as_str(), confirmed).await?;
    let mut job = state.write(&repo_id, "plumbing_set_symbolic_ref");
    if name.as_str() == "HEAD" {
        job = job.undoable(changing("setSymbolicRef", name.as_str()));
    }
    job.run(|git| async move { plumbing::set_symbolic_ref(&git, &name, &target).await })
        .await
}

/// Cannot be undone: needs `confirmed`.
#[tauri::command]
pub async fn plumbing_delete_symbolic_ref(
    state: State<'_>,
    repo_id: RepoId,
    name: SymbolicRefName,
    confirmed: Option<bool>,
) -> AppResult<()> {
    require_confirmation(confirmed, "deleting a symbolic ref")?;
    state
        .write(&repo_id, "plumbing_delete_symbolic_ref")
        .run(|git| async move { plumbing::delete_symbolic_ref(&git, &name).await })
        .await
}

#[tauri::command]
pub async fn plumbing_ref_format(state: State<'_>, repo_id: RepoId) -> AppResult<RefFormat> {
    state
        .read(&repo_id, "plumbing_ref_format")
        .run(|git| async move { plumbing::ref_format(&git).await })
        .await
}

/// Converts the storage of refs, which cannot be undone: without `dryRun`, needs `confirmed`.
#[tauri::command]
pub async fn plumbing_migrate_ref_format(
    state: State<'_>,
    repo_id: RepoId,
    format: RefFormat,
    dry_run: bool,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<String> {
    if !dry_run {
        require_confirmation(confirmed, "converting the storage of refs")?;
    }
    state
        .write(&repo_id, "plumbing_migrate_ref_format")
        .op(op_id)
        .run(|git| async move { plumbing::migrate_ref_format(&git, format, dry_run).await })
        .await
}
