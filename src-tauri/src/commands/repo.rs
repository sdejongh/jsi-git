//! The list of repositories. Changes are announced with `registry:changed`.

use std::path::{Path, PathBuf};

use git_core::{
    clone::{self, CloneOptions},
    config::{self, GitIdentity},
    maint,
    repo::{self, InitOptions, Operation, RepoInfo},
    status::{BranchStatus, StatusOptions, status},
    unopened::{self, RepoPrograms},
    validate::{BranchName, RemoteUrl},
};
use serde::Serialize;
use ts_rs::TS;

use super::State;
use crate::{
    error::AppResult,
    ids::{GroupId, OpId, RepoId},
    prompt::binding::Reach,
    registry::Registry,
    state::AppState,
};

/// What the sidebar and the header show about a repository.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RepoSummary {
    pub branch: BranchStatus,
    /// Changed files, including untracked and conflicted ones.
    pub changes: usize,
    pub conflicts: usize,
    pub stash_count: u32,
    /// Merge, rebase... in progress.
    pub operations: Vec<Operation>,
    /// Milliseconds since the Unix epoch.
    pub last_fetched_at: Option<u64>,
}

#[tauri::command]
pub async fn repo_list(state: State<'_>) -> AppResult<Registry> {
    Ok(state.registry.view())
}

/// Adds the repository that contains a path. If it is in the list already, returns its id. Runs
/// nothing in it if it is not trusted yet.
#[tauri::command]
pub async fn repo_add(
    state: State<'_>,
    path: PathBuf,
    group_id: Option<GroupId>,
) -> AppResult<RepoId> {
    absolute(&path)?;
    let id = state.registry.add(state.locate(&path).await?, group_id)?;
    state.registry_changed();
    Ok(id)
}

/// Looks for repositories in a folder, to add several at once. Returns their paths.
#[tauri::command]
pub async fn repo_scan(path: PathBuf, max_depth: usize) -> AppResult<Vec<String>> {
    let found = repo::scan(path, max_depth.min(10)).await?;
    let text = |path: &PathBuf| path.to_str().map(str::to_owned);
    Ok(found.iter().filter_map(text).collect())
}

/// Creates a repository, in a folder that can exist already, and adds it to the list.
#[tauri::command]
pub async fn repo_create(
    state: State<'_>,
    path: PathBuf,
    initial_branch: Option<BranchName>,
    bare: bool,
    group_id: Option<GroupId>,
) -> AppResult<RepoId> {
    absolute(&path)?;
    let options = InitOptions {
        initial_branch,
        bare,
        ..InitOptions::default()
    };
    let directory = path.clone();
    state
        .creating("repo_create", &path)?
        .run(|git| async move { repo::init(&git, &directory, &options).await.map(|_| ()) })
        .await?;
    add_created(state, path, group_id).await
}

/// Clones into a folder that is empty or does not exist, and adds the repository to the list.
#[tauri::command]
pub async fn repo_clone(
    state: State<'_>,
    url: RemoteUrl,
    path: PathBuf,
    options: Option<CloneOptions>,
    group_id: Option<GroupId>,
    op_id: Option<OpId>,
) -> AppResult<RepoId> {
    absolute(&path)?;
    let options = options.unwrap_or_default();
    let directory = path.clone();
    state
        .creating("repo_clone", &path)?
        .reaching(Reach::Url(url.to_string()))
        .op(op_id)
        .run(|git| async move {
            clone::clone(&git, &url, &directory, &options)
                .await
                .map(|_| ())
        })
        .await?;
    add_created(state, path, group_id).await
}

/// Adds a repository that the app has just created, which is trusted without asking.
pub(super) async fn add_created(
    state: State<'_>,
    path: PathBuf,
    group_id: Option<GroupId>,
) -> AppResult<RepoId> {
    state.adopt(&path)?;
    repo_add(state, path, group_id).await
}

/// What git could run in a repository, read from its files without running git: to ask the user
/// whether to trust it.
#[tauri::command]
pub async fn repo_programs(state: State<'_>, repo_id: RepoId) -> AppResult<RepoPrograms> {
    let found = state.registry.find(&repo_id)?;
    let programs = tokio::task::spawn_blocking(move || unopened::programs(&found)).await;
    programs.map_err(|error| std::io::Error::other(error).into())
}

/// The user trusts this repository, and the worktrees that share it. Git can run in it from now on.
#[tauri::command]
pub async fn repo_trust(state: State<'_>, repo_id: RepoId) -> AppResult<()> {
    state.trust(&repo_id).await
}

/// Forgets the trust in one of the `trustedFolders` of the list. Closes the tabs of its worktrees,
/// and cancels what runs in them.
#[tauri::command]
pub async fn repo_distrust(state: State<'_>, path: String) -> AppResult<()> {
    state.distrust(&path)
}

fn absolute(path: &Path) -> AppResult<()> {
    if path.is_absolute() {
        Ok(())
    } else {
        Err(git_core::GitError::invalid("the path is not absolute").into())
    }
}

/// Removes a repository from the list. Its files are not touched.
#[tauri::command]
pub async fn repo_forget(state: State<'_>, repo_id: RepoId) -> AppResult<()> {
    state.registry.remove(&repo_id)?;
    state.forget(&repo_id);
    state.registry_changed();
    Ok(())
}

/// Changes the name displayed. `null` goes back to that of the folder.
#[tauri::command]
pub async fn repo_rename(state: State<'_>, repo_id: RepoId, name: Option<String>) -> AppResult<()> {
    state.registry.rename(&repo_id, name.as_deref())?;
    state.registry_changed();
    Ok(())
}

/// Tells where a repository that moved is now.
#[tauri::command]
pub async fn repo_relocate(state: State<'_>, repo_id: RepoId, path: PathBuf) -> AppResult<()> {
    absolute(&path)?;
    let location = state.locate(&path).await?;
    state.registry.relocate(&repo_id, location)?;
    state.forget(&repo_id);
    if state.registry.view().open_tabs.contains(&repo_id) {
        state.watch(&repo_id).await;
    }
    state.registry_changed();
    Ok(())
}

/// Moves a repository to a group, before another one or at the end.
#[tauri::command]
pub async fn repo_move(
    state: State<'_>,
    repo_id: RepoId,
    group_id: Option<GroupId>,
    before_id: Option<RepoId>,
) -> AppResult<()> {
    state
        .registry
        .move_repo(&repo_id, group_id, before_id.as_ref())?;
    state.registry_changed();
    Ok(())
}

/// Opens a repository in a tab, which becomes the active one, and starts to watch it.
#[tauri::command]
pub async fn repo_open(state: State<'_>, repo_id: RepoId) -> AppResult<()> {
    state.open(&repo_id).await
}

/// Closes the tab of a repository, and stops watching it.
#[tauri::command]
pub async fn repo_close(state: State<'_>, repo_id: RepoId) -> AppResult<()> {
    state.registry.close_tab(&repo_id)?;
    state.watcher.close(&repo_id);
    state.registry_changed();
    Ok(())
}

/// Remembers the view displayed, to show it again next time.
#[tauri::command]
pub async fn repo_set_view(
    state: State<'_>,
    repo_id: RepoId,
    view: Option<String>,
) -> AppResult<()> {
    state.registry.set_view(&repo_id, view)
}

#[tauri::command]
pub async fn repo_summary(state: State<'_>, repo_id: RepoId) -> AppResult<RepoSummary> {
    summary(&state, &repo_id).await
}

pub async fn summary(state: &AppState, repo_id: &RepoId) -> AppResult<RepoSummary> {
    let is_bare = state.is_bare(repo_id)?;
    let last_fetched_at = state.last_fetch(repo_id)?;
    state
        .read(repo_id, "repo_summary")
        .run(|git| async move {
            let (status, operations) = if is_bare {
                (bare_status(&git).await?, Vec::new())
            } else {
                let options = StatusOptions::default();
                tokio::try_join!(status(&git, &options), repo::operations(&git))?
            };
            Ok(RepoSummary {
                changes: status.files.len(),
                conflicts: status
                    .files
                    .iter()
                    .filter(|file| file.conflict.is_some())
                    .count(),
                branch: status.branch,
                stash_count: status.stash_count,
                operations,
                last_fetched_at,
            })
        })
        .await
}

/// `git status` needs a worktree.
async fn bare_status(git: &git_core::Git) -> git_core::Result<git_core::status::Status> {
    let (name, oid) = match repo::head(git).await? {
        repo::Head::Unborn { branch } => (Some(branch), None),
        repo::Head::Branch { branch, oid } => (Some(branch), Some(oid)),
        repo::Head::Detached { oid } => (None, Some(oid)),
    };
    Ok(git_core::status::Status {
        branch: BranchStatus {
            name,
            oid,
            ..BranchStatus::default()
        },
        ..Default::default()
    })
}

/// What does not change while a repository is open: directories, object format...
#[tauri::command]
pub async fn repo_info(state: State<'_>, repo_id: RepoId) -> AppResult<RepoInfo> {
    state
        .read(&repo_id, "repo_info")
        .run(|git| async move { Ok(repo::open(&git).await?.info) })
        .await
}

/// Figures about a repository, too slow or too changeable for `repo_info`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RepoStatistics {
    /// Commits reachable from the branches, tags and HEAD.
    pub commit_count: u32,
    /// What the objects take on disk, in bytes.
    pub size_bytes: u64,
    /// Who commits are made as here.
    pub identity: GitIdentity,
}

#[tauri::command]
pub async fn repo_statistics(
    state: State<'_>,
    repo_id: RepoId,
    op_id: Option<OpId>,
) -> AppResult<RepoStatistics> {
    state
        .read(&repo_id, "repo_statistics")
        .op(op_id)
        .run(|git| async move {
            let (commit_count, objects, identity) = tokio::try_join!(
                repo::commit_count(&git),
                maint::count_objects(&git),
                config::identity(&git)
            )?;
            let kib = objects.loose_size_kib + objects.pack_size_kib;
            Ok(RepoStatistics {
                commit_count,
                size_bytes: kib * 1024,
                identity,
            })
        })
        .await
}
