//! Git configuration, identity, mailmap and attributes. Secrets come back masked.
//!
//! Restore points do not cover the configuration: what removes settings needs `confirmed`.
//!
//! The commands that take an optional repository work without one on the settings of the user, for
//! a computer where nothing is open yet.

use git_core::{
    RepoPath,
    config::{
        self, AttributesFile, ConfigAlias, ConfigEntry, ConfigKey, ConfigSection, ConfigTarget,
        GitIdentity, IdentityProfile,
    },
    files,
    undo::{AtRisk, SnapshotRequest},
};

use super::{State, require_confirmation};
use crate::{
    error::AppResult,
    ids::RepoId,
    state::{AppState, Job},
};

fn changing<'a>(state: &'a AppState, repo_id: Option<&'a RepoId>, name: &'static str) -> Job<'a> {
    match repo_id {
        Some(repo_id) => state.write(repo_id, name),
        None => state.outside(name),
    }
}

#[tauri::command]
pub async fn config_entries(
    state: State<'_>,
    repo_id: Option<RepoId>,
) -> AppResult<Vec<ConfigEntry>> {
    let job = match &repo_id {
        Some(repo_id) => state.read(repo_id, "config_entries"),
        None => state.read_outside("config_entries"),
    };
    job.run(|git| async move { config::entries(&git).await })
        .await
}

/// Whether git would run this value as a program or a shell command: warn before writing it.
#[tauri::command]
pub fn config_runs_program(key: String, value: String) -> bool {
    config::runs_program(&key, &value)
}

#[tauri::command]
pub async fn config_get_all(
    state: State<'_>,
    repo_id: RepoId,
    key: ConfigKey,
) -> AppResult<Vec<ConfigEntry>> {
    state
        .read(&repo_id, "config_get_all")
        .run(|git| async move { config::get_all(&git, &key).await })
        .await
}

#[tauri::command]
pub async fn config_set(
    state: State<'_>,
    repo_id: Option<RepoId>,
    target: ConfigTarget,
    key: ConfigKey,
    value: String,
) -> AppResult<()> {
    changing(&state, repo_id.as_ref(), "config_set")
        .run(|git| async move { config::set(&git, &target, &key, &value).await })
        .await
}

#[tauri::command]
pub async fn config_add(
    state: State<'_>,
    repo_id: Option<RepoId>,
    target: ConfigTarget,
    key: ConfigKey,
    value: String,
) -> AppResult<()> {
    changing(&state, repo_id.as_ref(), "config_add")
        .run(|git| async move { config::add(&git, &target, &key, &value).await })
        .await
}

#[tauri::command]
pub async fn config_replace_all(
    state: State<'_>,
    repo_id: Option<RepoId>,
    target: ConfigTarget,
    key: ConfigKey,
    value: String,
    confirmed: Option<bool>,
) -> AppResult<()> {
    require_confirmation(confirmed, "replacing all the values of a setting")?;
    changing(&state, repo_id.as_ref(), "config_replace_all")
        .run(|git| async move { config::replace_all(&git, &target, &key, &value).await })
        .await
}

#[tauri::command]
pub async fn config_replace_value(
    state: State<'_>,
    repo_id: RepoId,
    target: ConfigTarget,
    key: ConfigKey,
    old: String,
    new: String,
) -> AppResult<()> {
    state
        .write(&repo_id, "config_replace_value")
        .run(|git| async move { config::replace_value(&git, &target, &key, &old, &new).await })
        .await
}

#[tauri::command]
pub async fn config_unset_all(
    state: State<'_>,
    repo_id: Option<RepoId>,
    target: ConfigTarget,
    key: ConfigKey,
    confirmed: Option<bool>,
) -> AppResult<()> {
    require_confirmation(confirmed, "removing a setting")?;
    changing(&state, repo_id.as_ref(), "config_unset_all")
        .run(|git| async move { config::unset_all(&git, &target, &key).await })
        .await
}

#[tauri::command]
pub async fn config_unset_value(
    state: State<'_>,
    repo_id: RepoId,
    target: ConfigTarget,
    key: ConfigKey,
    value: String,
    confirmed: Option<bool>,
) -> AppResult<()> {
    require_confirmation(confirmed, "removing a setting")?;
    state
        .write(&repo_id, "config_unset_value")
        .run(|git| async move { config::unset_value(&git, &target, &key, &value).await })
        .await
}

#[tauri::command]
pub async fn config_rename_section(
    state: State<'_>,
    repo_id: RepoId,
    target: ConfigTarget,
    old: ConfigSection,
    new: ConfigSection,
) -> AppResult<()> {
    state
        .write(&repo_id, "config_rename_section")
        .run(|git| async move { config::rename_section(&git, &target, &old, &new).await })
        .await
}

#[tauri::command]
pub async fn config_remove_section(
    state: State<'_>,
    repo_id: RepoId,
    target: ConfigTarget,
    section: ConfigSection,
    confirmed: Option<bool>,
) -> AppResult<()> {
    require_confirmation(confirmed, "removing a section of settings")?;
    state
        .write(&repo_id, "config_remove_section")
        .run(|git| async move { config::remove_section(&git, &target, &section).await })
        .await
}

#[tauri::command]
pub async fn config_add_include(
    state: State<'_>,
    repo_id: RepoId,
    target: ConfigTarget,
    condition: Option<String>,
    path: String,
) -> AppResult<()> {
    state
        .write(&repo_id, "config_add_include")
        .run(|git| async move {
            config::add_include(&git, &target, condition.as_deref(), &path).await
        })
        .await
}

#[tauri::command]
pub async fn config_aliases(state: State<'_>, repo_id: RepoId) -> AppResult<Vec<ConfigAlias>> {
    state
        .read(&repo_id, "config_aliases")
        .run(|git| async move { config::aliases(&git).await })
        .await
}

#[tauri::command]
pub async fn config_identity(state: State<'_>, repo_id: RepoId) -> AppResult<GitIdentity> {
    state
        .read(&repo_id, "config_identity")
        .run(|git| async move { config::identity(&git).await })
        .await
}

/// A field left out is removed from that scope, so that a wider one applies.
#[tauri::command]
pub async fn config_set_identity(
    state: State<'_>,
    repo_id: RepoId,
    target: ConfigTarget,
    profile: IdentityProfile,
) -> AppResult<()> {
    state
        .write(&repo_id, "config_set_identity")
        .run(|git| async move { config::set_identity(&git, &target, &profile).await })
        .await
}

#[tauri::command]
pub async fn config_read_mailmap(state: State<'_>, repo_id: RepoId) -> AppResult<String> {
    state
        .read(&repo_id, "config_read_mailmap")
        .run(|git| async move { config::read_mailmap(&git).await })
        .await
}

/// A restore point for one file of the worktree, even if it is ignored.
async fn changing_file(
    state: &AppState,
    repo_id: &RepoId,
    path: RepoPath,
    operation: &str,
) -> AppResult<SnapshotRequest> {
    let checked = path.clone();
    let is_ignored = state
        .read(repo_id, "files_attributes")
        .run(|git| async move {
            let checks = files::check_ignore(&git, &[checked], false).await?;
            Ok(checks.iter().any(|check| check.ignored))
        })
        .await?;
    let request = SnapshotRequest::worktree(operation)
        .detail(path.display())
        .at_risk(AtRisk::Paths(vec![path.clone()]));
    Ok(if is_ignored {
        request.with_ignored([path])
    } else {
        request
    })
}

/// Can be undone.
#[tauri::command]
pub async fn config_write_mailmap(
    state: State<'_>,
    repo_id: RepoId,
    content: String,
) -> AppResult<()> {
    let path = RepoPath::new(".mailmap")?;
    let request = changing_file(&state, &repo_id, path, "writeMailmap").await?;
    state
        .write(&repo_id, "config_write_mailmap")
        .undoable(request)
        .run(|git| async move { config::write_mailmap(&git, &content).await })
        .await
}

#[tauri::command]
pub async fn config_check_mailmap(
    state: State<'_>,
    repo_id: RepoId,
    contacts: Vec<String>,
) -> AppResult<Vec<String>> {
    state
        .read(&repo_id, "config_check_mailmap")
        .run(|git| async move { config::check_mailmap(&git, &contacts).await })
        .await
}

#[tauri::command]
pub async fn config_read_attributes(
    state: State<'_>,
    repo_id: RepoId,
    file: AttributesFile,
) -> AppResult<String> {
    state
        .read(&repo_id, "config_read_attributes")
        .run(|git| async move { config::read_attributes(&git, &file).await })
        .await
}

/// A file of the worktree can be undone. The others cannot: they need `confirmed`.
#[tauri::command]
pub async fn config_write_attributes(
    state: State<'_>,
    repo_id: RepoId,
    file: AttributesFile,
    content: String,
    confirmed: Option<bool>,
) -> AppResult<()> {
    let request = match &file {
        AttributesFile::Worktree { directory } => {
            let mut bytes = Vec::new();
            if let Some(directory) = directory {
                bytes.extend_from_slice(directory.as_bytes());
                bytes.push(b'/');
            }
            bytes.extend_from_slice(b".gitattributes");
            let path = RepoPath::new(bytes)?;
            Some(changing_file(&state, &repo_id, path, "writeAttributes").await?)
        }
        AttributesFile::Info | AttributesFile::Global => {
            require_confirmation(
                confirmed,
                "replacing an attributes file outside the worktree",
            )?;
            None
        }
    };
    let mut job = state.write(&repo_id, "config_write_attributes");
    if let Some(request) = request {
        job = job.undoable(request);
    }
    job.run(|git| async move { config::write_attributes(&git, &file, &content).await })
        .await
}
