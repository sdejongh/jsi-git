//! Commit messages: supplying them to git without an editor, and reading those git prepared.
//!
//! Some operations only take their todo list or message from an editor. Rather than depending on a
//! program of the host, or on a script that would have to run on every system, git itself plays the
//! editor. The content is stored as an object, and the editor is `git cat-file blob <id> >`: git
//! adds the quoted path of the file to edit, and runs the whole with its own shell, also on
//! Windows, where Git for Windows comes with one. Nothing but a hexadecimal id is ever interpreted
//! by that shell, so no quoting or encoding can go wrong.
//!
//! Messages for a rebase go further and need no editor at all: see [`crate::rebase`].

use std::path::Path;

use crate::{
    error::{GitError, GitErrorKind, Result},
    runner::Git,
    text,
    validate::no_nul,
};

/// An editor that prints the file to edit, without its comments, and makes git give up. The comment
/// character must be known: see [`crate::rebase::plan`]. What it prints follows [`CAPTURE_TITLE`].
pub(crate) const CAPTURE_EDITOR: &str =
    r#"f() { echo jsi-git captured:; git stripspace --strip-comments <"$1"; return 1; }; f"#;
pub(crate) const CAPTURE_TITLE: &str = "jsi-git captured:";

/// The value of `GIT_EDITOR` or `GIT_SEQUENCE_EDITOR` that replaces the edited file by `content`.
pub(crate) async fn editor_writing(git: &Git, content: &str) -> Result<String> {
    let id = git
        .write("hash-object")
        .args(["-w", "--stdin"])
        .stdin(content)
        .run()
        .await?
        .text();
    Ok(format!("git cat-file blob {id} >"))
}

/// The same handle for commands that would open an editor, or that create commits from messages git
/// kept: nothing is asked, and messages are not altered.
///
/// By default git removes the lines starting with `#` after an editor, even if nobody edited
/// anything. Here comments never reach the final messages, so such lines belong to the user.
pub(crate) fn unattended(git: &Git) -> Git {
    git.with_env("GIT_EDITOR", ":")
        .with_env("GIT_SEQUENCE_EDITOR", ":")
        // Messages given to git are UTF-8, whatever the encoding configured for commits.
        .with_config("i18n.commitEncoding", "UTF-8")
        .with_config("commit.cleanup", "whitespace")
        .with_config("commit.status", "false")
}

/// Lets git remove its comments, as if an editor accepted a message that contains some.
pub(crate) fn removing_comments(git: &Git) -> Git {
    unattended(git).with_config("commit.cleanup", "strip")
}

/// Checks and tidies a message like git does with `--cleanup=whitespace`: no trailing spaces, no
/// empty lines at both ends, no consecutive ones inside, and a final line break.
pub(crate) fn clean(message: &str) -> Result<String> {
    let mut clean = String::with_capacity(message.len() + 1);
    let mut skipped = false;
    for line in no_nul("the message", message)?.lines() {
        let line = line.trim_end();
        if line.is_empty() {
            skipped = !clean.is_empty();
            continue;
        }
        if skipped {
            clean.push('\n');
            skipped = false;
        }
        clean.push_str(line);
        clean.push('\n');
    }
    if clean.is_empty() {
        return Err(GitError::invalid("the message is empty"));
    }
    Ok(clean)
}

/// Removes the list of conflicting files git adds at the end of a message, as comments meant to be
/// removed after editing. Lines of the message that look like comments are kept.
pub(crate) fn without_conflict_notes(message: &str) -> &str {
    let lines: Vec<&str> = message.split_inclusive('\n').collect();
    // From the end: `<comment>\t<path>` lines, `<comment> Conflicts:`, and with
    // `commit.cleanup=scissors` a few more under a scissors line. The comment prefix is
    // configurable, so it is deduced from the title.
    let Some((title, comment)) = lines.iter().enumerate().rev().find_map(|(index, line)| {
        let comment = line.trim_end().strip_suffix(" Conflicts:")?;
        (!comment.is_empty() && !comment.contains(char::is_whitespace)).then_some((index, comment))
    }) else {
        return message;
    };
    // Paths can contain line breaks, so only the first line of the list is certain to be a comment.
    let is_list = lines.get(title + 1).is_some_and(|line| {
        line.strip_prefix(comment)
            .is_some_and(|rest| rest.starts_with('\t'))
    });
    if !is_list {
        return message;
    }
    let is_note = |line: &&str| line.starts_with(comment);
    let scissors = lines[..title]
        .iter()
        .rposition(|line| line.starts_with(comment) && line.contains("- >8 -"))
        .filter(|start| lines[*start..title].iter().all(is_note));
    let end: usize = lines[..scissors.unwrap_or(title)]
        .iter()
        .map(|line| line.len())
        .sum();
    &message[..end]
}

/// Reads a text file of the git directory. `None` if it does not exist.
pub(crate) fn read_state(git_dir: &Path, name: &str) -> Option<String> {
    std::fs::read(git_dir.join(name))
        .ok()
        .map(|content| text::lossy(&content))
}

/// Replaces a file of the git directory.
pub(crate) fn write_state(git_dir: &Path, name: &str, content: &str) -> Result<()> {
    std::fs::write(git_dir.join(name), content).map_err(|error| {
        GitError::new(
            GitErrorKind::Io,
            format!("cannot write '{name}' in the git directory: {error}"),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleaning() {
        assert_eq!(
            clean("\n\n a  \r\n\n\n\n#b\n\n").unwrap(),
            " a\n\n#b\n".to_owned()
        );
        assert!(clean(" \n\n").is_err());
        assert!(clean("a\0").is_err());
    }

    #[test]
    fn conflict_notes_are_removed() {
        for (message, expected) in [
            ("a\n\n#1 b\n\n# Conflicts:\n#\tx\n#\ty\n", "a\n\n#1 b\n\n"),
            ("a\n\n; Conflicts:\n;\tx\n", "a\n\n"),
            (
                "a\n\n# ------------------------ >8 ------------------------\n\
                 # Do not modify or remove the line above.\n\
                 # Everything below it will be ignored.\n#\n# Conflicts:\n#\tx\n",
                "a\n\n",
            ),
            ("a\n\n# Conflicts:\n#\tx\ny\n", "a\n\n"),
            // Text of the user
            ("a\n\n# Conflicts:\nnone\n", "a\n\n# Conflicts:\nnone\n"),
            ("a\n\nKnown Conflicts:\n", "a\n\nKnown Conflicts:\n"),
            ("a\n#b\n", "a\n#b\n"),
        ] {
            assert_eq!(without_conflict_notes(message), expected);
        }
    }
}
