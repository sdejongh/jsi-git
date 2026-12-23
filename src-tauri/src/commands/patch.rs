//! Patches and mail. `git am` is in `am`. Applying patches can be undone; mail cannot.

use std::path::PathBuf;

use git_core::{
    GitError, RepoPath,
    files::{self, DiskPath},
    patch::{
        self, ApplyOptions, ApplyOutcome, EmailPreview, EmailRequest, FormatPatchOptions,
        PatchCheck, PatchSelection, PatchSource, PullRequestText, QuiltImportOptions,
    },
    undo::{AtRisk, SnapshotRequest},
    validate::{RemoteUrl, Revision},
};

use super::{State, require_confirmation};
use crate::{
    error::AppResult,
    ids::{OpId, RepoId},
    prompt::binding::Reach,
};

/// Writes one file per commit into `directory`, replacing files of the same names.
#[tauri::command]
pub async fn patch_format(
    state: State<'_>,
    repo_id: RepoId,
    selection: PatchSelection,
    directory: DiskPath,
    options: Option<FormatPatchOptions>,
    op_id: Option<OpId>,
) -> AppResult<Vec<String>> {
    let options = options.unwrap_or_default();
    state
        .write(&repo_id, "patch_format")
        .op(op_id)
        .run(|git| async move {
            patch::format_patch(&git, &selection, directory.as_path(), &options).await
        })
        .await
}

/// What a patch touches, and whether it applies.
#[tauri::command]
pub async fn patch_check(
    state: State<'_>,
    repo_id: RepoId,
    source: PatchSource,
    options: Option<ApplyOptions>,
) -> AppResult<PatchCheck> {
    let options = options.unwrap_or_default();
    state
        .read(&repo_id, "patch_check")
        .run(|git| async move { patch::check(&git, &source, &options).await })
        .await
}

/// Applies a patch without committing.
#[tauri::command]
pub async fn patch_apply(
    state: State<'_>,
    repo_id: RepoId,
    source: PatchSource,
    options: Option<ApplyOptions>,
    op_id: Option<OpId>,
) -> AppResult<ApplyOutcome> {
    let options = options.unwrap_or_default();
    // The files it can change, ignored ones included, which restore points otherwise leave out.
    let (paths, ignored) = state
        .read(&repo_id, "patch_check")
        .run(|git| {
            let (source, options) = (source.clone(), options.clone());
            async move {
                let checked = patch::check(&git, &source, &options).await?;
                let paths: Vec<RepoPath> =
                    checked.files.into_iter().map(|file| file.path).collect();
                let ignored = if paths.is_empty() {
                    Vec::new()
                } else {
                    let checks = files::check_ignore(&git, &paths, false).await?;
                    let ignored = checks.into_iter().filter(|check| check.ignored);
                    ignored.map(|check| check.path).collect()
                };
                Ok((paths, ignored))
            }
        })
        .await?;
    let request = SnapshotRequest::worktree("patchApply")
        .at_risk(AtRisk::Paths(paths))
        .with_ignored(ignored);
    state
        .write(&repo_id, "patch_apply")
        .op(op_id)
        .undoable(request)
        .run(|git| async move { patch::apply(&git, &source, &options).await })
        .await
}

/// The text asking someone to pull from `url`, which is contacted.
#[tauri::command]
pub async fn patch_request_pull(
    state: State<'_>,
    repo_id: RepoId,
    start: Revision,
    url: RemoteUrl,
    end: Option<Revision>,
    op_id: Option<OpId>,
) -> AppResult<PullRequestText> {
    state
        .read(&repo_id, "patch_request_pull")
        .reaching(Reach::Url(url.to_string()))
        .op(op_id)
        .run(|git| async move { patch::request_pull(&git, &start, &url, end.as_ref()).await })
        .await
}

/// A dry run of `patch_email_send`: nothing is sent. Runs the mail programs of the configuration.
#[tauri::command]
pub async fn patch_email_preview(
    state: State<'_>,
    repo_id: RepoId,
    request: EmailRequest,
    op_id: Option<OpId>,
) -> AppResult<EmailPreview> {
    state
        .read(&repo_id, "patch_email_preview")
        .op(op_id)
        .run(|git| async move { patch::preview_email(&git, &request).await })
        .await
}

/// **Sends mail.** `confirmation` is that of the preview the user saw; also needs `confirmed`.
#[tauri::command]
pub async fn patch_email_send(
    state: State<'_>,
    repo_id: RepoId,
    request: EmailRequest,
    confirmation: String,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<String> {
    require_confirmation(confirmed, "sending mail")?;
    state
        .write(&repo_id, "patch_email_send")
        .op(op_id)
        .run(|git| async move { patch::send_email(&git, &request, &confirmation).await })
        .await
}

/// Puts patch files in the drafts folder of the mail server: needs `confirmed`.
#[tauri::command]
pub async fn patch_imap_send(
    state: State<'_>,
    repo_id: RepoId,
    patches: Vec<DiskPath>,
    confirmed: Option<bool>,
    op_id: Option<OpId>,
) -> AppResult<()> {
    require_confirmation(confirmed, "uploading mail")?;
    let patches: Vec<PathBuf> = patches
        .iter()
        .map(|patch| patch.as_path().to_owned())
        .collect();
    state
        .write(&repo_id, "patch_imap_send")
        .op(op_id)
        .run(|git| async move {
            if patches.is_empty() {
                return Err(GitError::invalid("there is no patch"));
            }
            patch::imap_send(&git, patch::mailbox_of(&patches)?).await
        })
        .await
}

/// Commits a quilt series; can be undone.
#[tauri::command]
pub async fn patch_quiltimport(
    state: State<'_>,
    repo_id: RepoId,
    options: QuiltImportOptions,
    op_id: Option<OpId>,
) -> AppResult<String> {
    let mut job = state.write(&repo_id, "patch_quiltimport").op(op_id);
    if !options.dry_run {
        job = job.undoable(SnapshotRequest::worktree("quiltImport"));
    }
    job.run(|git| async move { patch::quiltimport(&git, &options).await })
        .await
}
