//! The git commands the app ran, for the activity panel.

use std::{collections::VecDeque, sync::Mutex};

use git_core::runner::CommandRecord;
use serde::Serialize;
use ts_rs::TS;

use crate::ids::{OpId, RepoId};

const CAPACITY: usize = 1000;

/// More is of no use to a reader, and there can be a thousand of them.
const MAX_STDERR: usize = 16 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LoggedCommand {
    pub repo_id: Option<RepoId>,
    pub op_id: Option<OpId>,
    /// Whether it only serves to make the operation undoable. To hide by default.
    pub is_internal: bool,
    /// Credentials are already removed. The result is `None` while it runs.
    pub record: CommandRecord,
}

#[derive(Default)]
pub struct CommandLog(Mutex<VecDeque<LoggedCommand>>);

impl CommandLog {
    /// Adds a command, or completes it if it is there already. Returns what was kept.
    pub fn record(&self, mut command: LoggedCommand) -> LoggedCommand {
        if let Some(result) = &mut command.record.result {
            truncate(&mut result.stderr);
        }
        let mut commands = crate::lock(&self.0);
        let same = |other: &&mut LoggedCommand| other.record.id == command.record.id;
        if let Some(known) = commands.iter_mut().rev().find(same) {
            *known = command.clone();
        } else {
            if commands.len() == CAPACITY {
                commands.pop_front();
            }
            commands.push_back(command.clone());
        }
        command
    }

    /// The latest first.
    pub fn list(&self, repo_id: Option<&RepoId>) -> Vec<LoggedCommand> {
        crate::lock(&self.0)
            .iter()
            .rev()
            .filter(|command| repo_id.is_none() || command.repo_id.as_ref() == repo_id)
            .cloned()
            .collect()
    }

    pub fn clear(&self) {
        crate::lock(&self.0).retain(|command| command.record.result.is_none());
    }
}

/// Keeps the end, where errors are.
fn truncate(text: &mut String) {
    if text.len() > MAX_STDERR {
        let mut start = text.len() - MAX_STDERR;
        while !text.is_char_boundary(start) {
            start += 1;
        }
        text.replace_range(..start, "[...]\n");
    }
}

#[cfg(test)]
mod tests {
    use git_core::runner::{CommandMode, CommandResult};

    use super::*;

    fn command(id: u64, repo: &str, stderr: Option<&str>) -> LoggedCommand {
        LoggedCommand {
            repo_id: Some(RepoId(repo.to_owned())),
            op_id: None,
            is_internal: false,
            record: CommandRecord {
                id,
                cwd: "/".to_owned(),
                command: "git status".to_owned(),
                mode: CommandMode::Read,
                started_at: 0,
                result: stderr.map(|stderr| CommandResult {
                    duration_ms: 1,
                    exit_code: Some(0),
                    cancelled: false,
                    stderr: stderr.to_owned(),
                }),
            },
        }
    }

    #[test]
    fn keeps_the_latest_and_merges_start_with_end() {
        let log = CommandLog::default();
        for id in 0..1200 {
            log.record(command(id, "a", None));
        }
        log.record(command(1199, "a", Some("done")));
        log.record(command(1200, "b", None));
        let list = log.list(None);
        assert_eq!(list.len(), CAPACITY);
        assert_eq!(list[0].record.id, 1200);
        assert!(list[1].record.result.is_some());
        assert_eq!(log.list(Some(&RepoId("b".to_owned()))).len(), 1);
        log.clear();
        assert_eq!(log.list(None).len(), CAPACITY - 1, "running ones stay");
    }

    #[test]
    fn long_messages_are_cut() {
        let log = CommandLog::default();
        let kept = log.record(command(1, "a", Some(&"é".repeat(MAX_STDERR))));
        let stderr = kept.record.result.unwrap().stderr;
        assert!(stderr.len() < MAX_STDERR + 10 && stderr.starts_with("[...]"));
    }
}
