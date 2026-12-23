//! Other systems: fast-import streams, Subversion, Perforce, CVS, and serving a repository.
//!
//! What publishes to a server cannot be undone and needs `confirmed`.

use std::path::Path;

use git_core::{
    GitError,
    files::DiskPath,
    interop::{
        self, CvsImportOptions, DaemonOptions, DepotPath, FastExportOptions, InstawebServer,
        InteropComponents, P4Action, SvnAction,
    },
    undo::SnapshotRequest,
    validate::RemoteUrl,
};
use serde::Serialize;
use ts_rs::TS;

use super::{State, repo::add_created, require_confirmation};
use crate::{
    error::AppResult,
    events::AppEvent,
    ids::{GroupId, OpId, RepoId},
};

/// `interop_daemon` accepts connections.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DaemonReady {
    pub op_id: OpId,
    pub url: String,
}

#[tauri::command]
pub async fn interop_components(state: State<'_>, repo_id: RepoId) -> AppResult<InteropComponents> {
    state
        .read(&repo_id, "interop_components")
        .run(|git| async move { interop::available(&git).await })
        .await
}

#[tauri::command]
pub async fn interop_fast_export(
    state: State<'_>,
    repo_id: RepoId,
    file: DiskPath,
    options: Option<FastExportOptions>,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    if file.as_path().exists() {
        require_confirmation(confirmed, "replacing a file")?;
    }
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "interop_fast_export")
        .op(op_id)
        .run(|git| async move { interop::fast_export(&git, file.as_path(), &options).await })
        .await
}

/// Imports a stream; the refs it changes can be restored.
#[tauri::command]
pub async fn interop_fast_import(
    state: State<'_>,
    repo_id: RepoId,
    file: DiskPath,
    force: bool,
    op_id: Option<OpId>,
) -> AppResult<()> {
    // Everything a stream can sensibly name.
    const REFS: [&str; 6] = [
        "refs/heads/",
        "refs/tags/",
        "refs/remotes/",
        "refs/notes/",
        "refs/replace/",
        "refs/stash",
    ];
    state
        .write(&repo_id, "interop_fast_import")
        .op(op_id)
        .undoable(SnapshotRequest::refs("fastImport", REFS))
        .run(|git| async move { interop::fast_import(&git, file.as_path(), force).await })
        .await
}

fn rebasing(operation: &str) -> SnapshotRequest {
    SnapshotRequest::worktree(operation).with_refs(["refs/heads/", "refs/remotes/"])
}

/// `git svn` in an existing clone. `dcommit` publishes: without `dryRun`, needs `confirmed`.
#[tauri::command]
pub async fn interop_svn(
    state: State<'_>,
    repo_id: RepoId,
    action: SvnAction,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<String> {
    let undoable = match &action {
        SvnAction::Clone { .. } => {
            return Err(GitError::invalid("use interop_svn_clone").into());
        }
        SvnAction::Dcommit { dry_run: false } => {
            require_confirmation(confirmed, "publishing to Subversion")?;
            Some(rebasing("svnDcommit"))
        }
        SvnAction::Rebase => Some(rebasing("svnRebase")),
        SvnAction::Dcommit { dry_run: true } | SvnAction::Fetch | SvnAction::Info => None,
    };
    let mut job = state.write(&repo_id, "interop_svn").op(op_id);
    if let Some(request) = undoable {
        job = job.undoable(request);
    }
    job.run(|git| async move { interop::svn(&git, &action).await })
        .await
}

/// `git p4` in an existing clone. Like `interop_svn` for `submit`.
#[tauri::command]
pub async fn interop_p4(
    state: State<'_>,
    repo_id: RepoId,
    action: P4Action,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<String> {
    let undoable = match &action {
        P4Action::Clone { .. } => return Err(GitError::invalid("use interop_p4_clone").into()),
        P4Action::Submit { dry_run: false } => {
            require_confirmation(confirmed, "publishing to Perforce")?;
            Some(rebasing("p4Submit"))
        }
        P4Action::Rebase => Some(rebasing("p4Rebase")),
        P4Action::Submit { dry_run: true } | P4Action::Sync => None,
    };
    let mut job = state.write(&repo_id, "interop_p4").op(op_id);
    if let Some(request) = undoable {
        job = job.undoable(request);
    }
    job.run(|git| async move { interop::p4(&git, &action).await })
        .await
}

fn text(path: &Path) -> AppResult<String> {
    path.to_str()
        .map(str::to_owned)
        .ok_or_else(|| GitError::invalid("the path is not valid text").into())
}

/// Clones a Subversion repository into `path`, and adds it to the list.
#[tauri::command]
pub async fn interop_svn_clone(
    state: State<'_>,
    url: RemoteUrl,
    path: DiskPath,
    standard_layout: bool,
    authors_file: Option<DiskPath>,
    group_id: Option<GroupId>,
    op_id: Option<OpId>,
) -> AppResult<RepoId> {
    let action = SvnAction::Clone {
        url,
        directory: text(path.as_path())?,
        standard_layout,
        authors_file: authors_file.map(|file| text(file.as_path())).transpose()?,
    };
    state
        .creating("interop_svn_clone", path.as_path())?
        .op(op_id)
        .run(|git| async move { interop::svn(&git, &action).await })
        .await?;
    add_created(state, path.as_path().to_owned(), group_id).await
}

#[tauri::command]
pub async fn interop_p4_clone(
    state: State<'_>,
    depot: DepotPath,
    path: DiskPath,
    group_id: Option<GroupId>,
    op_id: Option<OpId>,
) -> AppResult<RepoId> {
    let action = P4Action::Clone {
        depot,
        directory: text(path.as_path())?,
    };
    state
        .creating("interop_p4_clone", path.as_path())?
        .op(op_id)
        .run(|git| async move { interop::p4(&git, &action).await })
        .await?;
    add_created(state, path.as_path().to_owned(), group_id).await
}

/// Creates a repository from CVS, or updates one, and adds it to the list.
#[tauri::command]
pub async fn interop_cvsimport(
    state: State<'_>,
    options: CvsImportOptions,
    group_id: Option<GroupId>,
    op_id: Option<OpId>,
) -> AppResult<RepoId> {
    let directory = DiskPath::new(&options.directory)?;
    state
        .creating("interop_cvsimport", directory.as_path())?
        .op(op_id)
        .run(|git| async move { interop::cvsimport(&git, &options).await })
        .await?;
    add_created(state, directory.as_path().to_owned(), group_id).await
}

/// Serves this repository with `git daemon` until `op_id` is cancelled. `daemon:ready` tells the
/// address. Only reachable from this computer unless `listen` says otherwise.
#[tauri::command]
pub async fn interop_daemon(
    state: State<'_>,
    repo_id: RepoId,
    options: Option<DaemonOptions>,
    op_id: OpId,
) -> AppResult<()> {
    let options = options.unwrap_or_default();
    let sink = state.sink.clone();
    let id = op_id.clone();
    state
        // A read: it must not make commits wait.
        .read(&repo_id, "interop_daemon")
        .op(Some(op_id))
        .run(|git| async move {
            let ready = move |info: interop::DaemonInfo| {
                sink.emit(AppEvent::DaemonReady(DaemonReady {
                    op_id: id,
                    url: info.url,
                }));
            };
            interop::daemon(&git, &options, ready).await
        })
        .await
}

/// Starts a web server showing the repository, and returns its address.
#[tauri::command]
pub async fn interop_instaweb_start(
    state: State<'_>,
    repo_id: RepoId,
    server: InstawebServer,
    port: u16,
) -> AppResult<String> {
    state
        .write(&repo_id, "interop_instaweb_start")
        .run(|git| async move { interop::instaweb_start(&git, server, port).await })
        .await
}

#[tauri::command]
pub async fn interop_instaweb_stop(state: State<'_>, repo_id: RepoId) -> AppResult<()> {
    state
        .write(&repo_id, "interop_instaweb_stop")
        .run(|git| async move { interop::instaweb_stop(&git).await })
        .await
}
