//! The environment git runs in: independent of the user's locale and of how the app was started.

use std::{
    env,
    ffi::OsString,
    path::{Path, PathBuf},
};

use tokio::process::Command;

use super::CommandMode;

/// Variables that would redirect git to another repository or change what it prints. They are set
/// when the app is started from a git hook or alias, for instance.
const REMOVED: &[&str] = &[
    // `git rev-parse --local-env-vars`
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_COMMON_DIR",
    "GIT_CONFIG",
    "GIT_CONFIG_COUNT",
    "GIT_CONFIG_PARAMETERS",
    "GIT_DIR",
    "GIT_GRAFT_FILE",
    "GIT_IMPLICIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_INTERNAL_SUPER_PREFIX",
    "GIT_NO_REPLACE_OBJECTS",
    "GIT_OBJECT_DIRECTORY",
    "GIT_PREFIX",
    "GIT_REPLACE_REF_BASE",
    "GIT_SHALLOW_FILE",
    "GIT_WORK_TREE",
    // Interpretation of arguments and format of the output
    "GIT_NAMESPACE",
    "GIT_QUARANTINE_PATH",
    "GIT_LITERAL_PATHSPECS",
    "GIT_GLOB_PATHSPECS",
    "GIT_NOGLOB_PATHSPECS",
    "GIT_ICASE_PATHSPECS",
    "GIT_EXTERNAL_DIFF",
    "GIT_DIFF_OPTS",
    "GIT_REFLOG_ACTION",
    "GIT_TRACE",
    "GIT_TRACE_SETUP",
    "GIT_TRACE_PACKET",
    "GIT_TRACE_CURL",
    "GIT_TRACE_PERFORMANCE",
    "GIT_CURL_VERBOSE",
    "LANGUAGE",
];

/// Settings that change how output looks. Passed through the environment rather than as `-c`, so
/// that the commands shown to the user stay readable. `color.ui` alone is not enough: the more
/// specific variables win over it.
const CONFIG: &[(&str, &str)] = &[
    ("core.quotePath", "false"),
    ("core.pager", "cat"),
    ("color.ui", "false"),
    ("color.advice", "false"),
    ("color.branch", "false"),
    ("color.diff", "false"),
    ("color.grep", "false"),
    ("color.push", "false"),
    ("color.remote", "false"),
    ("color.status", "false"),
    ("color.transport", "false"),
    ("diff.mnemonicPrefix", "false"),
    ("diff.noprefix", "false"),
    ("diff.suppressBlankEmpty", "false"),
    ("log.follow", "false"),
    ("log.showSignature", "false"),
];

pub(super) fn configure(command: &mut Command, mode: CommandMode, extra: &[(String, String)]) {
    for name in REMOVED {
        command.env_remove(name);
    }
    strip_appimage(command);

    command
        // English messages, for the classification of errors. Not plain `C`: git would then treat
        // text as bytes, and case-insensitive searches would miss accented letters.
        .env("LC_ALL", "C.UTF-8")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_PAGER", "cat")
        // Never wait for an editor nobody sees: accept the message git proposes. The host sets its
        // own editor for the operations that need one.
        .env("GIT_EDITOR", ":")
        .env("GIT_SEQUENCE_EDITOR", ":");
    if mode == CommandMode::Read {
        command.env("GIT_OPTIONAL_LOCKS", "0");
    }

    let extra = extra
        .iter()
        .map(|(key, value)| (key.as_str(), value.as_str()));
    let config: Vec<_> = CONFIG.iter().copied().chain(extra).collect();
    command.env("GIT_CONFIG_COUNT", config.len().to_string());
    for (index, (key, value)) in config.into_iter().enumerate() {
        command.env(format!("GIT_CONFIG_KEY_{index}"), key);
        command.env(format!("GIT_CONFIG_VALUE_{index}"), value);
    }
}

/// An AppImage starts with search paths pointing to the libraries it bundles. The system's git,
/// ssh and hooks must not load those, nor any other program the app starts.
pub fn strip_appimage(command: &mut Command) {
    let Some(root) = env::var_os("APPDIR").filter(|root| !root.is_empty()) else {
        return;
    };
    for (name, value) in env::vars_os() {
        if name == "APPDIR" {
            continue;
        }
        if let Some(cleaned) = without_entries_under(&value, Path::new(&root)) {
            if cleaned.is_empty() {
                command.env_remove(name);
            } else {
                command.env(name, cleaned);
            }
        }
    }
}

/// `None` if no entry of the search path `value` is under `root`.
fn without_entries_under(value: &OsString, root: &Path) -> Option<OsString> {
    let entries: Vec<PathBuf> = env::split_paths(value).collect();
    if !entries.iter().any(|entry| entry.starts_with(root)) {
        return None;
    }
    let kept = entries.into_iter().filter(|entry| !entry.starts_with(root));
    env::join_paths(kept).ok()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn appimage_entries_are_removed() {
        let root = Path::new("/tmp/.mount_x");
        let clean = |value: &str| without_entries_under(&value.into(), root);
        assert_eq!(clean("/usr/lib:/lib"), None);
        assert_eq!(clean("/tmp/.mount_x/usr/lib:/lib"), Some("/lib".into()));
        assert_eq!(clean("/tmp/.mount_x/usr"), Some("".into()));
    }
}
