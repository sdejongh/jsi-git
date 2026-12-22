//! Finding the commit that introduced a change.

use git_core::{
    bisect::{
        self, BisectResetResult, BisectRunResult, BisectStartOptions, BisectState, BisectVerdict,
    },
    validate::Revision,
};

use super::{State, stream::Lines};
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
};

#[tauri::command]
pub async fn bisect_state(state: State<'_>, repo_id: RepoId) -> AppResult<Option<BisectState>> {
    state
        .read(&repo_id, "bisect_state")
        .run(|git| async move { bisect::state(&git).await })
        .await
}

/// The commits still suspected.
#[tauri::command]
pub async fn bisect_candidates(state: State<'_>, repo_id: RepoId) -> AppResult<Vec<String>> {
    state
        .read(&repo_id, "bisect_candidates")
        .run(|git| async move { bisect::candidates(&git).await })
        .await
}

#[tauri::command]
pub async fn bisect_start(
    state: State<'_>,
    repo_id: RepoId,
    options: Option<BisectStartOptions>,
    op_id: Option<OpId>,
) -> AppResult<BisectState> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "bisect_start")
        .op(op_id)
        .run(|git| async move { bisect::start(&git, &options).await })
        .await
}

/// Gives the verdict on some commits, or on the current one if `revisions` is empty.
#[tauri::command]
pub async fn bisect_mark(
    state: State<'_>,
    repo_id: RepoId,
    verdict: BisectVerdict,
    revisions: Vec<Revision>,
    op_id: Option<OpId>,
) -> AppResult<BisectState> {
    state
        .write(&repo_id, "bisect_mark")
        .op(op_id)
        .run(|git| async move { bisect::mark(&git, verdict, &revisions).await })
        .await
}

#[tauri::command]
pub async fn bisect_reset(
    state: State<'_>,
    repo_id: RepoId,
    revision: Option<Revision>,
    op_id: Option<OpId>,
) -> AppResult<BisectResetResult> {
    state
        .write(&repo_id, "bisect_reset")
        .op(op_id)
        .run(|git| async move { bisect::reset(&git, revision.as_ref()).await })
        .await
}

#[tauri::command]
pub async fn bisect_log(state: State<'_>, repo_id: RepoId) -> AppResult<String> {
    state
        .read(&repo_id, "bisect_log")
        .run(|git| async move { bisect::log(&git).await })
        .await
}

#[tauri::command]
pub async fn bisect_replay(
    state: State<'_>,
    repo_id: RepoId,
    log: String,
    op_id: Option<OpId>,
) -> AppResult<BisectState> {
    state
        .write(&repo_id, "bisect_replay")
        .op(op_id)
        .run(|git| async move { bisect::replay(&git, &log).await })
        .await
}

/// Tests each commit with `command`, run in a shell. **Runs what the user typed**, with the files
/// of old commits. The output comes with `console:output`; cancel to stop.
#[tauri::command]
pub async fn bisect_run(
    state: State<'_>,
    repo_id: RepoId,
    command: String,
    op_id: OpId,
) -> AppResult<BisectRunResult> {
    let sink = state.sink.clone();
    let id = op_id.clone();
    state
        .write(&repo_id, "bisect_run")
        .op(Some(op_id))
        .run(|git| async move {
            let lines = Lines::default();
            let running = bisect::run(&git, &command, |line| lines.push(line));
            lines.forward(&*sink, &id, running).await
        })
        .await
}
