//! External merge tools, and `rerere`, which remembers resolutions.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{entry, not_in_conflict};
use crate::{
    error::{GitError, GitErrorKind, Result},
    path::{RepoPath, argument_batches},
    repo,
    runner::Git,
    status::ConflictKind,
    validate::checked_string,
};

checked_string!(
    /// Name of a merge tool known to git, such as `meld`, or configured by the user.
    MergeToolName,
    "merge tool",
    |name| {
        if name.is_empty() || name.starts_with('-') {
            return Err("it is empty or starts with '-'");
        }
        // It becomes part of a setting and of a script name.
        if !name
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | '+'))
        {
            return Err("it can only contain letters, digits and any of - _ . +");
        }
        Ok(())
    }
);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MergeTool {
    pub name: MergeToolName,
    /// In English, as described by git. Mentions the tools that have no window of their own, which
    /// cannot be used from here.
    pub description: String,
    pub is_installed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MergeTools {
    /// `merge.guitool`, or else `merge.tool`.
    pub configured: Option<String>,
    pub tools: Vec<MergeTool>,
}

/// The merge tools git can start.
pub async fn merge_tools(git: &Git) -> Result<MergeTools> {
    let mut configured = None;
    for key in ["merge.guitool", "merge.tool"] {
        let output = git
            .read("config")
            .args(["--get", key])
            .ok_codes(&[0, 1])
            .run()
            .await?;
        if configured.is_none() && output.success() {
            configured = Some(output.text());
        }
    }
    let output = git.read("mergetool").arg("--tool-help").run().await?;
    Ok(MergeTools {
        configured,
        tools: parse_tools(&output.text()),
    })
}

/// There is no other format than the text of the help: indented lines under titles.
fn parse_tools(help: &str) -> Vec<MergeTool> {
    let mut tools = Vec::new();
    let mut is_installed = true;
    for line in help.lines() {
        if line.contains("not currently available") {
            is_installed = false;
        }
        let Some(tool) = line.strip_prefix("\t\t") else {
            continue;
        };
        let (name, description) = tool.split_once(char::is_whitespace).unwrap_or((tool, ""));
        // Those of the user are listed as the setting that defines them.
        let name = name.strip_suffix(".cmd").unwrap_or(name);
        if let Ok(name) = MergeToolName::new(name) {
            tools.push(MergeTool {
                name,
                description: description.trim().to_owned(),
                is_installed,
            });
        }
    }
    tools
}

/// Opens a file in conflict in an external tool, waits until it is closed, and tells whether the
/// conflict is resolved. The configured tool is used if none is given. **Destructive.**
///
/// This can last as long as the user wants: cancel the handle to close the tool.
pub async fn run_merge_tool(
    git: &Git,
    path: &RepoPath,
    tool: Option<&MergeToolName>,
) -> Result<bool> {
    let file = entry(git, path).await?;
    let is_text = file.kind == ConflictKind::BothModified || file.kind == ConflictKind::BothAdded;
    let is_file = |version: &Option<super::ConflictVersion>| {
        version
            .as_ref()
            .is_some_and(super::ConflictVersion::is_file)
    };
    // Git would ask what to do on a terminal.
    if !is_text || !is_file(&file.ours) || !is_file(&file.theirs) {
        return Err(GitError::new(
            GitErrorKind::Unsupported,
            format!("'{}' has no contents to merge", path.display()),
        ));
    }
    let output = git
        .write("mergetool")
        // The original can be restored: no need to leave a copy in the worktree.
        .config("mergetool.keepBackup", "false")
        .arg("--no-prompt")
        // Uses `merge.guitool` if it is set.
        .arg_if(tool.is_none(), "--gui")
        .opt("--tool=", tool)
        .paths([path])
        .output()
        .await?;
    let is_resolved = match entry(git, path).await {
        Ok(_) => false,
        Err(error) if error == not_in_conflict(path) => true,
        Err(error) => return Err(error),
    };
    // Closing the tool without resolving is a failure for git, but not here. A tool that cannot
    // start is one.
    let cannot_start = ["is not available as", "Unknown merge tool", "cmd not set"]
        .iter()
        .any(|phrase| output.stderr.contains(phrase) || output.text().contains(phrase));
    if !is_resolved && cannot_start {
        return Err(GitError::new(
            GitErrorKind::Unsupported,
            format!("the merge tool cannot start: {}", output.stderr.trim()),
        ));
    }
    Ok(is_resolved)
}

/// What git knows about remembering resolutions ("reuse recorded resolution").
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RerereStatus {
    pub is_enabled: bool,
    /// Files resolved this way are also staged.
    pub auto_update: bool,
    /// Files whose resolution will be remembered when it is committed.
    pub recording: Vec<RepoPath>,
}

pub async fn rerere_status(git: &Git) -> Result<RerereStatus> {
    let flag = async |key: &str| -> Result<Option<bool>> {
        let output = git
            .read("config")
            .args(["--type=bool", "--get", key])
            .ok_codes(&[0, 1])
            .run()
            .await?;
        Ok(output.success().then(|| output.text() == "true"))
    };
    let cache = git
        .read("rev-parse")
        .args(["--path-format=absolute", "--git-path", "rr-cache"])
        .run()
        .await?
        .text();
    // `<id>\t<path>` records. `git rerere status` prints the same, ambiguously for paths that
    // contain line breaks.
    let git_dir = repo::git_dir(git).await?;
    let recorded = std::fs::read(git_dir.join("MERGE_RR")).unwrap_or_default();
    let recording = recorded
        .split(|byte| *byte == 0)
        .filter_map(|record| crate::parse::split_once(record, b'\t'))
        .map(|(_, path)| RepoPath::from_git(path))
        .collect();
    Ok(RerereStatus {
        is_enabled: match flag("rerere.enabled").await? {
            Some(enabled) => enabled,
            None => std::path::Path::new(&cache).is_dir(),
        },
        auto_update: flag("rerere.autoUpdate").await?.unwrap_or(false),
        recording,
    })
}

/// Turns the memory of resolutions on or off for this repository.
pub async fn set_rerere_enabled(git: &Git, enabled: bool, auto_update: bool) -> Result<()> {
    for (key, value) in [
        ("rerere.enabled", enabled),
        ("rerere.autoUpdate", auto_update),
    ] {
        git.write("config")
            .args(["--local", "--type=bool", key])
            .arg(value.to_string())
            .run()
            .await?;
    }
    Ok(())
}

/// Forgets how the current conflicts of these files were resolved, if the remembered resolution is
/// wrong. The files themselves do not change: see [`restore_conflict`](super::restore_conflict).
pub async fn forget_resolutions(git: &Git, paths: &[RepoPath]) -> Result<()> {
    for batch in argument_batches(paths) {
        git.write("rerere").arg("forget").paths(batch).run().await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tool_help() {
        let tools = parse_tools(
            "'git mergetool --tool=<tool>' may be set to one of the following:\n\
             \t\tmeld             Use Meld (requires a graphical session)\n\
             \n\tuser-defined:\n\t\tmine.cmd /bin/mine \"$LOCAL\"\n\
             \nThe following tools are valid, but not currently available:\n\
             \t\tkdiff3           Use KDiff3\n\nSome of the tools listed above...\n",
        );
        let summary: Vec<_> = tools
            .iter()
            .map(|tool| (tool.name.as_str(), tool.is_installed))
            .collect();
        assert_eq!(summary, [("meld", true), ("mine", true), ("kdiff3", false)]);
    }
}
