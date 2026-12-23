//! Remotes, and exchanging commits with them. All of these can ask for a password.
//!
//! What a push overwrites or deletes on the server cannot be undone: it needs `confirmed`, unless it
//! is a dry run.

use git_core::{
    refs::{self, Remote},
    remote::{self, AddRemoteOptions, Refspec, RemoteHead},
    sync::{
        self, FetchOptions, FetchedRef, LsRemoteOptions, MirrorPushOptions, PullOptions,
        PullResult, PushDestination, PushForce, PushOptions, PushRef, PushResult, RemoteRefs,
        RemoteSource,
    },
    undo::SnapshotRequest,
    validate::{BranchName, RemoteName, RemoteUrl},
};

use super::{State, require_confirmation};
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
    prompt::binding::Reach,
    state::{before_fetch, loses_refs},
};

#[tauri::command]
pub async fn remote_list(state: State<'_>, repo_id: RepoId) -> AppResult<Vec<Remote>> {
    state
        .read(&repo_id, "remote_list")
        .run(|git| async move { refs::remotes(&git).await })
        .await
}

#[tauri::command]
pub async fn remote_add(
    state: State<'_>,
    repo_id: RepoId,
    name: RemoteName,
    url: RemoteUrl,
    options: Option<AddRemoteOptions>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "remote_add")
        .reaching(Reach::Url(url.to_string()))
        .op(op_id)
        .run(|git| async move { remote::add_remote(&git, &name, &url, &options).await })
        .await
}

#[tauri::command]
pub async fn remote_rename(
    state: State<'_>,
    repo_id: RepoId,
    from: RemoteName,
    to: RemoteName,
) -> AppResult<()> {
    state
        .write(&repo_id, "remote_rename")
        .run(|git| async move { remote::rename_remote(&git, &from, &to).await })
        .await
}

#[tauri::command]
pub async fn remote_remove(state: State<'_>, repo_id: RepoId, name: RemoteName) -> AppResult<()> {
    // The local branches lose their upstream.
    let refs = [format!("refs/remotes/{name}/"), "refs/heads/".to_owned()];
    state
        .write(&repo_id, "remote_remove")
        .undoable(SnapshotRequest::refs("remoteRemove", refs).detail(name.as_str()))
        .run(|git| async move { remote::remove_remote(&git, &name).await })
        .await
}

/// Replaces the addresses. Without any for `push`, those for `fetch` are used.
#[tauri::command]
pub async fn remote_set_urls(
    state: State<'_>,
    repo_id: RepoId,
    name: RemoteName,
    fetch: Vec<RemoteUrl>,
    push: Vec<RemoteUrl>,
) -> AppResult<()> {
    state
        .write(&repo_id, "remote_set_urls")
        .run(|git| async move {
            remote::set_fetch_urls(&git, &name, &fetch).await?;
            remote::set_push_urls(&git, &name, &push).await
        })
        .await
}

/// Replaces what a fetch without details brings, and what a plain `git push` sends.
#[tauri::command]
pub async fn remote_set_refspecs(
    state: State<'_>,
    repo_id: RepoId,
    name: RemoteName,
    fetch: Vec<Refspec>,
    push: Vec<Refspec>,
) -> AppResult<()> {
    state
        .write(&repo_id, "remote_set_refspecs")
        .run(|git| async move {
            remote::set_fetch_refspecs(&git, &name, &fetch).await?;
            remote::set_push_refspecs(&git, &name, &push).await
        })
        .await
}

/// Changes the default branch of a remote, `refs/remotes/<name>/HEAD`.
#[tauri::command]
pub async fn remote_set_head(
    state: State<'_>,
    repo_id: RepoId,
    name: RemoteName,
    head: RemoteHead,
    op_id: Option<OpId>,
) -> AppResult<()> {
    state
        .write(&repo_id, "remote_set_head")
        .reaching(Reach::Remote(name.to_string()))
        .op(op_id)
        .run(|git| async move { remote::set_head(&git, &name, &head).await })
        .await
}

/// Deletes the remote-tracking branches that are gone from the server, and returns their names.
/// With `dryRun`, only lists them.
#[tauri::command]
pub async fn remote_prune(
    state: State<'_>,
    repo_id: RepoId,
    name: RemoteName,
    dry_run: bool,
    op_id: Option<OpId>,
) -> AppResult<Vec<String>> {
    let job = if dry_run {
        state.read(&repo_id, "remote_prune")
    } else {
        let refs = [format!("refs/remotes/{name}/")];
        let request = SnapshotRequest::refs("remotePrune", refs).detail(name.as_str());
        state.write(&repo_id, "remote_prune").undoable(request)
    };
    job.op(op_id)
        .reaching(Reach::Remote(name.to_string()))
        .run(|git| async move { remote::prune(&git, &name, dry_run).await })
        .await
}

/// Fetches all remotes, or one. Returns the refs that changed.
#[tauri::command]
pub async fn remote_fetch(
    state: State<'_>,
    repo_id: RepoId,
    options: Option<FetchOptions>,
    op_id: Option<OpId>,
) -> AppResult<Vec<FetchedRef>> {
    let mut options = options.unwrap_or_default();
    if options.prune.is_none() && state.settings.get().fetch.prune {
        options.prune = Some(true);
    }
    state
        .write(&repo_id, "remote_fetch")
        .reaching(Reach::remote(options.remote.as_ref()))
        .op(op_id)
        .undoable(before_fetch())
        .run_undoable_if(
            |fetched: &Vec<_>| loses_refs(fetched),
            |git| async move { Ok(sync::fetch(&git, &options).await?) },
        )
        .await
}

/// Conflicts are a result: the merge or the rebase is then in progress.
#[tauri::command]
pub async fn remote_pull(
    state: State<'_>,
    repo_id: RepoId,
    options: Option<PullOptions>,
    op_id: Option<OpId>,
) -> AppResult<PullResult> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "remote_pull")
        .reaching(Reach::remote(options.remote.as_ref()))
        .op(op_id)
        .undoable(SnapshotRequest::worktree("pull").with_refs(["refs/stash"]))
        .run(|git| async move { sync::pull(&git, &options).await })
        .await
}

/// Where a plain push of this branch goes. `null` if git would not know.
#[tauri::command]
pub async fn remote_push_destination(
    state: State<'_>,
    repo_id: RepoId,
    branch: BranchName,
) -> AppResult<Option<PushDestination>> {
    state
        .read(&repo_id, "remote_push_destination")
        .run(|git| async move { sync::push_destination(&git, &branch).await })
        .await
}

/// Refs that the server refuses are in the result, with the reason. Forcing a ref, with a lease too,
/// or deleting one needs `confirmed`, except in a dry run.
#[tauri::command]
pub async fn remote_push(
    state: State<'_>,
    repo_id: RepoId,
    remote: RemoteName,
    refs: Vec<PushRef>,
    options: Option<PushOptions>,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<PushResult> {
    let options = options.unwrap_or_default();
    let loses = refs
        .iter()
        .any(|push| push.source.is_none() || push.force != PushForce::No);
    if loses && !options.dry_run {
        require_confirmation(confirmed, "overwriting or deleting what is on the server")?;
    }
    state
        .write(&repo_id, "remote_push")
        .reaching(Reach::Remote(remote.to_string()))
        .op(op_id)
        .run(|git| async move { sync::push(&git, &remote, &refs, &options).await })
        .await
}

/// Makes the server the same as this repository, and deletes there what is not here. Needs
/// `confirmed`, except in a dry run.
#[tauri::command]
pub async fn remote_push_mirror(
    state: State<'_>,
    repo_id: RepoId,
    remote: RemoteName,
    options: Option<MirrorPushOptions>,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<PushResult> {
    let options = options.unwrap_or_default();
    if !options.dry_run {
        require_confirmation(confirmed, "mirroring to the server")?;
    }
    state
        .write(&repo_id, "remote_push_mirror")
        .reaching(Reach::Remote(remote.to_string()))
        .op(op_id)
        .run(|git| async move { sync::push_mirror(&git, &remote, &options).await })
        .await
}

/// The branches and tags on a server, without fetching them.
#[tauri::command]
pub async fn remote_refs(
    state: State<'_>,
    repo_id: RepoId,
    source: RemoteSource,
    options: Option<LsRemoteOptions>,
    op_id: Option<OpId>,
) -> AppResult<RemoteRefs> {
    let options = options.unwrap_or_default();
    let reach = match &source {
        RemoteSource::Name { name } => Reach::Remote(name.to_string()),
        RemoteSource::Url { url } => Reach::Url(url.to_string()),
    };
    state
        .read(&repo_id, "remote_refs")
        .reaching(reach)
        .op(op_id)
        .run(|git| async move { sync::ls_remote(&git, &source, &options).await })
        .await
}
