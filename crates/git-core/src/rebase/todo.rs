//! The todo list of an interactive rebase: reading that of git, and writing one git can execute
//! without ever asking for a message.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    commit::{commit_tree, message_only},
    error::{GitError, Result},
    log::{self, Commit},
    message::clean,
    runner::Git,
    validate::{CommitId, FullRefName, checked_string},
};

/// First line of the message of the commits created here to carry a message. Git ignores the first
/// line of a message that starts with `amend!`, like those of `commit --fixup=amend:`.
const CARRIER: &str = "amend! [jsi-git]";

checked_string!(
    /// Name given to a point of the history during a rebase that recreates merges.
    RebaseLabel,
    "label",
    |name| {
        // The start of a new history, in the words of git.
        if name == "[new root]" {
            return Ok(());
        }
        if name.is_empty() || name.starts_with(['-', '#']) {
            return Err("it is empty, or starts with '-' or '#'");
        }
        if name
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || "~^:?*[\\".contains(c))
            || name.contains("..")
        {
            return Err("it cannot contain spaces, '..' or any of ~ ^ : ? * [ \\");
        }
        Ok(())
    }
);

/// A line of the todo list.
///
/// `Squash`, `Fixup` and `Message` apply to the commit made by the steps before them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum RebaseStep {
    Pick {
        commit: CommitId,
    },
    /// Picks, with another message. The hooks that check messages are not run.
    Reword {
        commit: CommitId,
        /// The current one if not given, as in a list that was not edited yet.
        #[serde(default)]
        #[ts(optional)]
        message: Option<String>,
    },
    /// Picks, then stops with [`StopReason::Edit`](crate::outcome::StopReason::Edit).
    Edit {
        commit: CommitId,
    },
    /// Adds the changes of this commit to the previous one.
    Squash {
        commit: CommitId,
        /// Message of the resulting commit. If not given, that of this commit is added to those
        /// before.
        #[serde(default)]
        #[ts(optional)]
        message: Option<String>,
    },
    /// Adds the changes of this commit to the previous one, and forgets its message.
    Fixup {
        commit: CommitId,
        /// Forgets the messages before instead. If this one starts with an `amend! ...` line, the
        /// line is left out.
        #[serde(default)]
        use_message: bool,
    },
    /// Leaves the commit out. The same as removing the step, but visible.
    Drop {
        commit: CommitId,
    },
    /// Replaces the message of the previous commit, whichever steps made it.
    Message {
        message: String,
    },
    /// Runs a shell command, and stops if it fails.
    Exec {
        command: String,
    },
    Break,
    /// Names the current point, for `Reset` and `Merge`. `onto` always exists.
    Label {
        name: RebaseLabel,
    },
    /// Continues from a label.
    Reset {
        target: RebaseLabel,
    },
    /// Merges labels into the current point.
    Merge {
        /// The merge to recreate, whose message and author are kept.
        #[serde(default)]
        #[ts(optional)]
        commit: Option<CommitId>,
        heads: Vec<RebaseLabel>,
        /// That of `commit` if not given, or the one git proposes.
        #[serde(default)]
        #[ts(optional)]
        message: Option<String>,
    },
    /// Moves a branch to this point when the rebase ends.
    UpdateRef {
        name: FullRefName,
    },
}

impl RebaseStep {
    /// The commit whose changes or message the step uses.
    pub(super) fn commit(&self) -> Option<&CommitId> {
        match self {
            Self::Pick { commit }
            | Self::Reword { commit, .. }
            | Self::Edit { commit }
            | Self::Squash { commit, .. }
            | Self::Fixup { commit, .. }
            | Self::Drop { commit } => Some(commit),
            Self::Merge { commit, .. } => commit.as_ref(),
            _ => None,
        }
    }

    /// Whether the step changes the commit made before it.
    pub(super) fn is_meld(&self) -> bool {
        matches!(
            self,
            Self::Squash { .. } | Self::Fixup { .. } | Self::Message { .. }
        )
    }
}

/// A commit of a todo list, with the message to edit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RebaseCommit {
    pub commit: Commit,
    /// Without the final line break.
    pub message: String,
}

/// Reads a todo list of git, without interpreting what [`write`] does to carry messages.
pub(super) fn parse(list: &str) -> Result<Vec<RebaseStep>> {
    let mut steps = Vec::new();
    for line in list.lines() {
        let line = line.trim_start();
        // Comments start with any character, or even a string, but not with a letter in practice.
        if !line.starts_with(|c: char| c.is_ascii_lowercase()) {
            continue;
        }
        steps.extend(parse_line(line).map_err(|error| {
            GitError::parse("the todo list", format!("'{line}': {}", error.message))
        })?);
    }
    Ok(steps)
}

fn parse_line(line: &str) -> Result<Option<RebaseStep>> {
    let (command, rest) = line.split_once([' ', '\t']).unwrap_or((line, ""));
    let rest = rest.trim();
    let mut words = rest.split_whitespace();
    let mut commit = || CommitId::new(words.next().unwrap_or_default());
    Ok(Some(match command {
        "pick" | "p" => RebaseStep::Pick { commit: commit()? },
        "reword" | "r" => RebaseStep::Reword {
            commit: commit()?,
            message: None,
        },
        "edit" | "e" => RebaseStep::Edit { commit: commit()? },
        "squash" | "s" => RebaseStep::Squash {
            commit: commit()?,
            message: None,
        },
        "fixup" | "f" => {
            let option = rest.strip_prefix("-C ").or(rest.strip_prefix("-c "));
            let id = option.unwrap_or(rest).split_whitespace().next();
            RebaseStep::Fixup {
                commit: CommitId::new(id.unwrap_or_default())?,
                use_message: option.is_some(),
            }
        }
        "drop" | "d" => RebaseStep::Drop { commit: commit()? },
        "exec" | "x" => RebaseStep::Exec {
            command: rest.to_owned(),
        },
        "break" | "b" => RebaseStep::Break,
        "label" | "l" => RebaseStep::Label {
            name: RebaseLabel::new(rest.split_whitespace().next().unwrap_or_default())?,
        },
        "reset" | "t" => {
            let target = if rest.starts_with("[new root]") {
                "[new root]"
            } else {
                rest.split_whitespace().next().unwrap_or_default()
            };
            RebaseStep::Reset {
                target: RebaseLabel::new(target)?,
            }
        }
        "merge" | "m" => {
            let mut words = rest.split_whitespace().peekable();
            let commit = match words.next_if(|word| matches!(*word, "-C" | "-c")) {
                Some(_) => Some(CommitId::new(words.next().unwrap_or_default())?),
                None => None,
            };
            RebaseStep::Merge {
                commit,
                heads: words
                    .take_while(|word| *word != "#")
                    .map(RebaseLabel::new)
                    .collect::<Result<_>>()?,
                message: None,
            }
        }
        "update-ref" | "u" => RebaseStep::UpdateRef {
            name: FullRefName::new(rest)?,
        },
        "noop" => return Ok(None),
        _ => return Err(GitError::invalid("unknown command")),
    }))
}

/// Reads the commits of steps, once each.
pub(super) async fn commits<'a>(
    git: &Git,
    steps: impl IntoIterator<Item = &'a RebaseStep>,
) -> Result<Vec<RebaseCommit>> {
    let ids: Vec<&str> = steps
        .into_iter()
        .filter_map(|step| Some(step.commit()?.as_str()))
        .collect();
    let commits = log::with_messages(git, ids).await?;
    Ok(commits
        .into_iter()
        .map(|(commit, message)| RebaseCommit {
            commit,
            message: message.trim_end().to_owned(),
        })
        .collect())
}

fn find<'a>(commits: &'a [RebaseCommit], id: &CommitId) -> Option<&'a RebaseCommit> {
    commits
        .iter()
        .find(|found| found.commit.oid.starts_with(id.as_str()))
}

/// Turns the commits that only carry a message back into the steps they were made from.
pub(super) fn fold(steps: Vec<RebaseStep>, commits: &[RebaseCommit]) -> Vec<RebaseStep> {
    let mut folded: Vec<RebaseStep> = Vec::new();
    for step in steps {
        let carried = match &step {
            RebaseStep::Fixup {
                commit,
                use_message: true,
            } => find(commits, commit)
                .and_then(|found| found.message.strip_prefix(CARRIER))
                .map(|message| message.trim().to_owned()),
            _ => None,
        };
        let Some(carried) = carried else {
            folded.push(step);
            continue;
        };
        match folded.last_mut() {
            Some(last @ RebaseStep::Pick { .. }) => {
                if let Some(commit) = last.commit().cloned() {
                    *last = RebaseStep::Reword {
                        commit,
                        message: Some(carried),
                    };
                }
            }
            Some(
                last @ RebaseStep::Fixup {
                    use_message: false, ..
                },
            ) => {
                if let Some(commit) = last.commit().cloned() {
                    *last = RebaseStep::Squash {
                        commit,
                        message: Some(carried),
                    };
                }
            }
            _ => folded.push(RebaseStep::Message { message: carried }),
        }
    }
    folded
}

/// What the list is executed from.
pub(super) enum Start {
    /// The beginning of a rebase.
    New,
    /// The middle of one, where the last commit has this message, if it is known.
    After(Option<String>),
}

/// Writes the list for git. `signoff` is the `Signed-off-by` line to add to new messages.
///
/// A message is carried by a commit without changes, melded with `fixup -C`. This needs no editor,
/// and since everything is in the list, the rebase can be continued later, even from a terminal.
pub(super) async fn write(
    git: &Git,
    steps: &[RebaseStep],
    start: Start,
    signoff: Option<&str>,
) -> Result<String> {
    if steps.is_empty() {
        return Err(GitError::invalid(
            "the list is empty: drop the commits explicitly to remove them all",
        ));
    }
    let commits = self::commits(git, steps).await?;
    let message_of = |id: &CommitId| -> Result<String> {
        let found = find(&commits, id)
            .ok_or_else(|| GitError::invalid(format!("'{id}' is not a commit")))?;
        Ok(found.message.clone())
    };

    let is_new = matches!(start, Start::New);
    // Message of the last commit, as it will be.
    let mut current = match start {
        Start::New => None,
        Start::After(message) => message,
    };
    let mut has_commit = !is_new;
    // Whether git does not know this message yet, and the commit to give it with.
    let mut pending = false;
    let mut anchor = "HEAD".to_owned();
    let mut labels: HashMap<&str, Option<String>> = HashMap::new();
    let mut lines: Vec<String> = Vec::new();

    for (index, step) in steps.iter().enumerate() {
        if step.is_meld() && !has_commit {
            return Err(GitError::invalid(
                "the first commit cannot be melded into a previous one",
            ));
        }
        if let Some(commit) = step.commit() {
            anchor = commit.to_string();
        }
        match step {
            RebaseStep::Pick { commit }
            | RebaseStep::Reword { commit, .. }
            | RebaseStep::Edit { commit } => {
                let verb = match step {
                    RebaseStep::Edit { .. } => "edit",
                    _ => "pick",
                };
                lines.push(format!("{verb} {commit}"));
                current = Some(message_of(commit)?);
                if let RebaseStep::Reword {
                    message: Some(message),
                    ..
                } = step
                {
                    current = Some(clean(message)?);
                    pending = true;
                }
                has_commit = true;
            }
            RebaseStep::Squash { commit, message } => {
                lines.push(format!("fixup {commit}"));
                current = Some(match message {
                    Some(message) => clean(message)?,
                    None => {
                        let before = current.ok_or_else(|| {
                            GitError::invalid(
                                "the message to complete is not known: give the whole one",
                            )
                        })?;
                        join(&before, &message_of(commit)?)
                    }
                });
                pending = true;
            }
            RebaseStep::Fixup {
                commit,
                use_message: false,
            } => lines.push(format!("fixup {commit}")),
            RebaseStep::Fixup {
                commit,
                use_message: true,
            } => {
                lines.push(format!("fixup -C {commit}"));
                let message = message_of(commit)?;
                current = Some(match message.strip_prefix("amend! ") {
                    Some(rest) => {
                        let body = rest.split_once('\n').map_or("", |(_, body)| body);
                        body.trim_start_matches('\n').to_owned()
                    }
                    None => message,
                });
                pending = false;
            }
            RebaseStep::Message { message } => {
                current = Some(clean(message)?);
                pending = true;
            }
            RebaseStep::Drop { commit } => lines.push(format!("drop {commit}")),
            RebaseStep::Exec { command } => {
                if command.trim().is_empty() || command.contains(['\n', '\r', '\0']) {
                    return Err(GitError::invalid("a command must be on one line"));
                }
                lines.push(format!("exec {}", command.trim()));
            }
            RebaseStep::Break => lines.push("break".to_owned()),
            RebaseStep::Label { name } => {
                lines.push(format!("label {name}"));
                labels.insert(name.as_str(), current.clone());
            }
            RebaseStep::Reset { target } => {
                lines.push(format!("reset {target}"));
                current = labels.get(target.as_str()).cloned().flatten();
                has_commit = true;
            }
            RebaseStep::Merge {
                commit,
                heads,
                message,
            } => {
                let heads: Vec<&str> = heads.iter().map(RebaseLabel::as_str).collect();
                if heads.is_empty() {
                    return Err(GitError::invalid("a merge needs something to merge"));
                }
                let heads = heads.join(" ");
                let message = message.as_deref().map(clean).transpose()?;
                current = match (&message, commit) {
                    (Some(message), _) => Some(message.clone()),
                    (None, Some(commit)) => Some(message_of(commit)?),
                    (None, None) => None,
                };
                let model = match (message, commit) {
                    (None, commit) => commit.as_ref().map(CommitId::to_string),
                    (Some(message), commit) => {
                        let message = with_signoff(message, signoff);
                        let original = commit.as_ref().and_then(|id| find(&commits, id));
                        Some(reworded(git, original, &message).await?)
                    }
                };
                lines.push(match model {
                    Some(model) => format!("merge -C {model} {heads}"),
                    None => format!("merge {heads}"),
                });
                has_commit = true;
            }
            RebaseStep::UpdateRef { name } => lines.push(format!("update-ref {name}")),
        }

        // The message goes with the last change to the commit.
        let is_last = !steps.get(index + 1).is_some_and(RebaseStep::is_meld);
        if pending && is_last {
            pending = false;
            if let Some(message) = &current {
                let message = with_signoff(message.clone(), signoff);
                let carrier = format!("{CARRIER}\n\n{message}");
                let id = message_only(git, &anchor, &carrier).await?;
                lines.push(format!("fixup -C {id}"));
            }
        }
    }
    // Git takes an empty list for a change of mind.
    if lines.iter().all(|line| line.starts_with("drop ")) {
        lines.push("noop".to_owned());
    }
    Ok(lines.join("\n") + "\n")
}

/// The same merge with another message. Git takes the message and the author from it, or the whole
/// commit if nothing changed before it.
async fn reworded(git: &Git, original: Option<&RebaseCommit>, message: &str) -> Result<String> {
    let Some(RebaseCommit { commit, .. }) = original else {
        return commit_tree(git, "HEAD^{tree}", &[], message).await;
    };
    // Not `commit.author`, which `.mailmap` corrects.
    let author = git
        .read("log")
        .args(["--no-walk", "--date=raw", "--format=%an%x00%ae%x00%ad"])
        .arg("--encoding=UTF-8")
        .rev(&commit.oid)
        .paths([])
        .run()
        .await?
        .text();
    let mut git = git.clone();
    for (name, value) in ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_AUTHOR_DATE"]
        .iter()
        .zip(author.split('\0'))
    {
        let prefix = if *name == "GIT_AUTHOR_DATE" { "@" } else { "" };
        git = git.with_env(name, format!("{prefix}{value}"));
    }
    commit_tree(
        &git,
        &format!("{}^{{tree}}", commit.oid),
        &commit.parents,
        message,
    )
    .await
}

/// Messages one after the other, as git proposes for a squash. The first line of automatic
/// messages (`squash! ...`) is left out.
fn join(first: &str, second: &str) -> String {
    let is_automatic = ["squash! ", "fixup! ", "amend! "]
        .iter()
        .any(|prefix| second.starts_with(prefix));
    let second = if is_automatic {
        second.split_once('\n').map_or("", |(_, body)| body)
    } else {
        second
    };
    let (first, second) = (first.trim_end(), second.trim());
    if second.is_empty() {
        format!("{first}\n")
    } else {
        format!("{first}\n\n{second}\n")
    }
}

/// Git signs off the commits it picks, but not the messages given with `fixup -C`.
fn with_signoff(message: String, signoff: Option<&str>) -> String {
    let Some(signoff) = signoff.filter(|line| !message.lines().any(|found| found == *line)) else {
        return message;
    };
    let last = message.trim_end().lines().next_back().unwrap_or_default();
    let is_trailer = last.split_once(": ").is_some_and(|(key, _)| {
        !key.is_empty() && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    }) && message.trim_end().contains("\n\n");
    let separator = if is_trailer { "\n" } else { "\n\n" };
    format!("{}{separator}{signoff}\n", message.trim_end())
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    fn id(text: &str) -> CommitId {
        CommitId::new(text).unwrap()
    }

    #[test]
    fn every_command() {
        let list = format!(
            "label onto\n\n# comment\n; other comment\npick {A} # pick x\nr {A} x\nedit {A}\n\
             s {A}\nfixup {A} # y\nf -C {A} # y\nfixup -c {A}\nd {A}\nexec make test  # z\nbreak\n\
             reset [new root]\nreset onto # x\nmerge -C {A} a b # Merge\nm side\n\
             update-ref refs/heads/é\nnoop\n"
        );
        let steps = parse(&list).unwrap();
        let commit = || id(A);
        let label = |name: &str| RebaseLabel::new(name).unwrap();
        assert_eq!(
            steps,
            [
                RebaseStep::Label {
                    name: label("onto")
                },
                RebaseStep::Pick { commit: commit() },
                RebaseStep::Reword {
                    commit: commit(),
                    message: None
                },
                RebaseStep::Edit { commit: commit() },
                RebaseStep::Squash {
                    commit: commit(),
                    message: None
                },
                RebaseStep::Fixup {
                    commit: commit(),
                    use_message: false
                },
                RebaseStep::Fixup {
                    commit: commit(),
                    use_message: true
                },
                RebaseStep::Fixup {
                    commit: commit(),
                    use_message: true
                },
                RebaseStep::Drop { commit: commit() },
                RebaseStep::Exec {
                    command: "make test  # z".to_owned()
                },
                RebaseStep::Break,
                RebaseStep::Reset {
                    target: label("[new root]")
                },
                RebaseStep::Reset {
                    target: label("onto")
                },
                RebaseStep::Merge {
                    commit: Some(commit()),
                    heads: vec![label("a"), label("b")],
                    message: None
                },
                RebaseStep::Merge {
                    commit: None,
                    heads: vec![label("side")],
                    message: None
                },
                RebaseStep::UpdateRef {
                    name: FullRefName::new("refs/heads/é").unwrap()
                },
            ]
        );
        assert!(parse("pick zzz\n").is_err());
        assert!(parse("whatever\n").is_err());
    }

    #[test]
    fn unsafe_values_are_refused() {
        for json in [
            r#"{"type":"pick","commit":"--exec=x"}"#,
            r#"{"type":"label","name":"a\nexec x"}"#,
            r#"{"type":"updateRef","name":"refs/heads/a\nexec x"}"#,
        ] {
            assert!(serde_json::from_str::<RebaseStep>(json).is_err(), "{json}");
        }
    }

    #[test]
    fn joined_messages() {
        assert_eq!(join("a\n", "b\n\n#c\n"), "a\n\nb\n\n#c\n");
        assert_eq!(join("a", "squash! a\n\nmore"), "a\n\nmore\n");
        assert_eq!(join("a", "fixup! a"), "a\n");
    }

    #[test]
    fn signing_off() {
        let line = Some("Signed-off-by: A <a@x>");
        let sign = |message: &str| with_signoff(message.to_owned(), line);
        assert_eq!(sign("a\n"), "a\n\nSigned-off-by: A <a@x>\n");
        assert_eq!(sign("a: b\n"), "a: b\n\nSigned-off-by: A <a@x>\n");
        assert_eq!(
            sign("a\n\nX-Y: z\n"),
            "a\n\nX-Y: z\nSigned-off-by: A <a@x>\n"
        );
        assert_eq!(sign(&sign("a\n")), sign("a\n"));
    }
}
