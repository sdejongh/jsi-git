//! Creating and amending commits. Can ask for the passphrase of the signing key.

use git_core::{
    commit::{
        self, CommitOptions, CommitResult, FixupKind, MessageTemplate, PreparedMessage,
        SigningConfig,
    },
    undo::SnapshotRequest,
    validate::Revision,
};

use super::State;
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
};

fn before(options: &CommitOptions) -> SnapshotRequest {
    // Hooks can change files.
    SnapshotRequest::worktree(if options.amend { "amend" } else { "commit" })
}

/// Commits. A refusal by a hook fails with `hookFailed`, its output in `stderr`. Undo gives back
/// what was staged, and the merge in progress if the commit ended one.
#[tauri::command]
pub async fn commit_create(
    state: State<'_>,
    repo_id: RepoId,
    options: Option<CommitOptions>,
    op_id: Option<OpId>,
) -> AppResult<CommitResult> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "commit_create")
        .op(op_id)
        .undoable(before(&options))
        .run(|git| async move { commit::commit(&git, &options).await })
        .await
}

/// Commits a correction to an older commit, to be melded into it by an autosquash rebase.
#[tauri::command]
pub async fn commit_fixup(
    state: State<'_>,
    repo_id: RepoId,
    target: Revision,
    kind: FixupKind,
    options: Option<CommitOptions>,
    op_id: Option<OpId>,
) -> AppResult<CommitResult> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "commit_fixup")
        .op(op_id)
        .undoable(before(&options))
        .run(|git| async move { commit::fixup(&git, &target, &kind, &options).await })
        .await
}

/// The message git prepared for the commit that ends a merge, cherry-pick or revert.
#[tauri::command]
pub async fn commit_prepared_message(
    state: State<'_>,
    repo_id: RepoId,
) -> AppResult<Option<PreparedMessage>> {
    state
        .read(&repo_id, "commit_prepared_message")
        .run(|git| async move { commit::prepared_message(&git).await })
        .await
}

#[tauri::command]
pub async fn commit_message_template(
    state: State<'_>,
    repo_id: RepoId,
) -> AppResult<Option<MessageTemplate>> {
    state
        .read(&repo_id, "commit_message_template")
        .run(|git| async move { commit::message_template(&git).await })
        .await
}

#[tauri::command]
pub async fn commit_recent_messages(
    state: State<'_>,
    repo_id: RepoId,
    count: Option<u32>,
    only_mine: Option<bool>,
) -> AppResult<Vec<String>> {
    let count = count.unwrap_or(20).min(200);
    let only_mine = only_mine.unwrap_or_default();
    state
        .read(&repo_id, "commit_recent_messages")
        .run(|git| async move { commit::recent_messages(&git, count, only_mine).await })
        .await
}

#[tauri::command]
pub async fn commit_signing_config(state: State<'_>, repo_id: RepoId) -> AppResult<SigningConfig> {
    state
        .read(&repo_id, "commit_signing_config")
        .run(|git| async move { commit::signing_config(&git).await })
        .await
}
