//! Submodules. What discards their changes needs `confirmed`; it also takes a restore point in
//! each of them, to undo from the submodule opened as a repository.

use std::{path::PathBuf, sync::Arc};

use git_core::{
    RepoPath,
    submodule::{self, AddSubmoduleOptions, Submodule, SubmoduleState, UpdateSubmoduleOptions},
    undo::SnapshotRequest,
    validate::{BranchName, RemoteUrl},
    worktree::WorktreeContent,
};

use super::{State, require_confirmation, stream::Lines};
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
    prompt::binding::Reach,
    state::AppState,
};

#[tauri::command]
pub async fn submodule_list(
    state: State<'_>,
    repo_id: RepoId,
    recursive: bool,
) -> AppResult<Vec<Submodule>> {
    state
        .read(&repo_id, "submodule_list")
        .run(|git| async move { submodule::list(&git, recursive).await })
        .await
}

/// What `submodule_deinit` and `submodule_remove` would delete, ignored files included.
#[tauri::command]
pub async fn submodule_content(
    state: State<'_>,
    repo_id: RepoId,
    path: RepoPath,
) -> AppResult<WorktreeContent> {
    state
        .read(&repo_id, "submodule_content")
        .run(|git| async move { submodule::content(&git, &path).await })
        .await
}

/// A restore point in each checked out submodule that `paths` selects (all if empty).
async fn in_submodules(
    state: &Arc<AppState>,
    repo_id: &RepoId,
    paths: &[RepoPath],
    recursive: bool,
    operation: &str,
) -> AppResult<Vec<(PathBuf, SnapshotRequest)>> {
    let (root, modules) = state
        .read(repo_id, "submodule_list")
        .run(|git| async move {
            let modules = submodule::list(&git, recursive).await?;
            Ok((git.cwd().to_owned(), modules))
        })
        .await?;
    let is_selected = |module: &Submodule| {
        paths.is_empty()
            || paths.iter().any(|path| {
                let inside = module.path.as_bytes().strip_prefix(path.as_bytes());
                inside.is_some_and(|rest| rest.is_empty() || rest.starts_with(b"/"))
            })
    };
    let is_present = |module: &Submodule| {
        !matches!(
            module.state,
            SubmoduleState::NotInitialized | SubmoduleState::NotCheckedOut
        )
    };
    modules
        .iter()
        .filter(|module| is_selected(module) && is_present(module))
        .map(|module| {
            let request = SnapshotRequest::worktree(operation);
            Ok((module.path.under(&root)?, request))
        })
        .collect()
}

#[tauri::command]
pub async fn submodule_add(
    state: State<'_>,
    repo_id: RepoId,
    url: RemoteUrl,
    path: Option<RepoPath>,
    options: Option<AddSubmoduleOptions>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "submodule_add")
        .reaching(Reach::Repository)
        .reaching(Reach::Url(url.to_string()))
        .op(op_id)
        .run(|git| async move { submodule::add(&git, &url, path.as_ref(), &options).await })
        .await
}

#[tauri::command]
pub async fn submodule_init(
    state: State<'_>,
    repo_id: RepoId,
    paths: Vec<RepoPath>,
) -> AppResult<()> {
    state
        .write(&repo_id, "submodule_init")
        .run(|git| async move { submodule::init(&git, &paths).await })
        .await
}

/// With `force`, needs `confirmed`.
#[tauri::command]
pub async fn submodule_update(
    state: State<'_>,
    repo_id: RepoId,
    paths: Vec<RepoPath>,
    options: Option<UpdateSubmoduleOptions>,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let options = options.unwrap_or_default();
    let mut points = Vec::new();
    if options.force {
        require_confirmation(confirmed, "discarding the changes of submodules")?;
        points = in_submodules(
            &state,
            &repo_id,
            &paths,
            options.recursive,
            "submoduleUpdate",
        )
        .await?;
    }
    state
        .write(&repo_id, "submodule_update")
        .reaching(Reach::Repository)
        .op(op_id)
        .undoable_in(points)
        .run(|git| async move { submodule::update(&git, &paths, &options).await })
        .await
}

#[tauri::command]
pub async fn submodule_sync(
    state: State<'_>,
    repo_id: RepoId,
    paths: Vec<RepoPath>,
    recursive: bool,
) -> AppResult<()> {
    state
        .write(&repo_id, "submodule_sync")
        .run(|git| async move { submodule::sync(&git, &paths, recursive).await })
        .await
}

/// Git refuses to delete changed and untracked files without `force`, but deletes the ignored ones: no
/// restore point has them, so they need `confirmed` too.
async fn require_no_ignored(
    state: &State<'_>,
    repo_id: &RepoId,
    paths: Vec<RepoPath>,
    confirmed: Option<bool>,
) -> AppResult<()> {
    if confirmed == Some(true) {
        return Ok(());
    }
    let has_ignored = state
        .read(repo_id, "submodule_content")
        .run(|git| async move {
            for path in &paths {
                if !submodule::content(&git, path).await?.ignored.is_empty() {
                    return Ok(true);
                }
            }
            Ok(false)
        })
        .await?;
    if has_ignored {
        require_confirmation(confirmed, "deleting the ignored files of submodules")?;
    }
    Ok(())
}

/// With `force`, needs `confirmed`: changes and untracked files of the submodules are lost. Also needs
/// it when `submodule_content` lists ignored files.
#[tauri::command]
pub async fn submodule_deinit(
    state: State<'_>,
    repo_id: RepoId,
    paths: Vec<RepoPath>,
    force: bool,
    all: bool,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let mut points = Vec::new();
    if force {
        require_confirmation(confirmed, "discarding the changes of submodules")?;
        // Nothing is selected without paths, unless `all` says everything.
        if all || !paths.is_empty() {
            let selected = if all { &[] } else { &paths[..] };
            points = in_submodules(&state, &repo_id, selected, true, "submoduleDeinit").await?;
        }
    } else {
        let mut selected = paths.clone();
        if paths.is_empty() && all {
            let list = state.read(&repo_id, "submodule_list");
            let modules = list
                .run(|git| async move { submodule::list(&git, false).await })
                .await?;
            selected = modules.into_iter().map(|module| module.path).collect();
        }
        require_no_ignored(&state, &repo_id, selected, confirmed).await?;
    }
    state
        .write(&repo_id, "submodule_deinit")
        .op(op_id)
        .undoable_in(points)
        .run(|git| async move { submodule::deinit(&git, &paths, force, all).await })
        .await
}

/// Stages the removal. Undo brings back the entry and `.gitmodules`; `submodule_update` then
/// checks the files out. Needs `confirmed` in the same cases as `submodule_deinit`.
#[tauri::command]
pub async fn submodule_remove(
    state: State<'_>,
    repo_id: RepoId,
    path: RepoPath,
    force: bool,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let mut points = Vec::new();
    if force {
        require_confirmation(confirmed, "discarding the changes of a submodule")?;
        points = in_submodules(
            &state,
            &repo_id,
            std::slice::from_ref(&path),
            true,
            "submoduleRemove",
        )
        .await?;
    } else {
        require_no_ignored(&state, &repo_id, vec![path.clone()], confirmed).await?;
    }
    let request = SnapshotRequest::worktree("submoduleRemove").detail(path.display());
    state
        .write(&repo_id, "submodule_remove")
        .op(op_id)
        .undoable(request)
        .undoable_in(points)
        .run(|git| async move { submodule::remove(&git, &path, force).await })
        .await
}

#[tauri::command]
pub async fn submodule_set_branch(
    state: State<'_>,
    repo_id: RepoId,
    path: RepoPath,
    branch: Option<BranchName>,
) -> AppResult<()> {
    state
        .write(&repo_id, "submodule_set_branch")
        .run(|git| async move { submodule::set_branch(&git, &path, branch.as_ref()).await })
        .await
}

#[tauri::command]
pub async fn submodule_set_url(
    state: State<'_>,
    repo_id: RepoId,
    path: RepoPath,
    url: RemoteUrl,
) -> AppResult<()> {
    state
        .write(&repo_id, "submodule_set_url")
        .run(|git| async move { submodule::set_url(&git, &path, &url).await })
        .await
}

#[tauri::command]
pub async fn submodule_fetch(
    state: State<'_>,
    repo_id: RepoId,
    recursive: bool,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "submodule_fetch")
        .reaching(Reach::Repository)
        .op(op_id)
        .run(|git| async move { submodule::fetch(&git, recursive).await })
        .await
}

/// Runs `command` in a shell, in every checked out submodule. **Runs what the user typed**, with
/// unknown effects: needs `confirmed`. The output comes with `console:output`.
#[tauri::command]
pub async fn submodule_foreach(
    state: State<'_>,
    repo_id: RepoId,
    command: String,
    recursive: bool,
    confirmed: Option<bool>,
    op_id: OpId,
) -> AppResult<String> {
    require_confirmation(confirmed, "what a command does in submodules")?;
    let sink = state.sink.clone();
    let id = op_id.clone();
    state
        .write(&repo_id, "submodule_foreach")
        .op(Some(op_id))
        .run(|git| async move {
            let lines = Lines::default();
            let running = submodule::foreach(&git, &command, recursive, |line| lines.push(line));
            lines.forward(&*sink, &id, running).await
        })
        .await
}
