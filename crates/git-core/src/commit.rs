//! Creating and amending commits, and what helps to write them: templates, messages prepared by
//! git, previous messages, signing configuration.
//!
//! **Destructive**: with [`CommitOptions::amend`], the previous version of the commit is only
//! reachable through the reflog. The caller takes a restore point first.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, Result},
    log::{self, Trailer},
    message::{clean, read_state, unattended, without_conflict_notes},
    path::{RepoPath, os_string_from_bytes},
    repo,
    runner::Git,
    text,
    validate::{Revision, no_nul},
};

/// Whether to sign commits and tags.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(export)]
pub enum Signing {
    /// As configured: see [`signing_config`].
    #[default]
    Default,
    Never,
    /// Even if the configuration does not ask for it.
    Always {
        /// The configured key if not given.
        #[serde(default)]
        #[ts(optional)]
        key: Option<String>,
    },
}

impl Signing {
    /// The option of `commit`, `merge`, `rebase`, `cherry-pick` and `revert`.
    pub(crate) fn arg(&self) -> Result<Option<String>> {
        Ok(match self {
            Self::Default => None,
            Self::Never => Some("--no-gpg-sign".to_owned()),
            Self::Always { key: None } => Some("--gpg-sign".to_owned()),
            Self::Always { key: Some(key) } => {
                Some(format!("--gpg-sign={}", no_nul("the signing key", key)?))
            }
        })
    }
}

/// Name and address of the author of a commit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CommitIdentity {
    pub name: String,
    pub email: String,
}

impl CommitIdentity {
    fn format(&self) -> Result<String> {
        let is_valid = |text: &str| {
            !text
                .chars()
                .any(|c| c.is_control() || matches!(c, '<' | '>'))
        };
        if self.name.trim().is_empty() || !is_valid(&self.name) || !is_valid(&self.email) {
            return Err(GitError::invalid(format!(
                "invalid identity '{} <{}>'",
                self.name.escape_debug(),
                self.email.escape_debug()
            )));
        }
        Ok(format!("{} <{}>", self.name.trim(), self.email.trim()))
    }
}

/// A date with the time zone to record.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CommitDate {
    /// Seconds since the Unix epoch.
    pub time: i64,
    /// Minutes east of UTC.
    pub utc_offset: i32,
}

impl CommitDate {
    fn format(self) -> String {
        let sign = if self.utc_offset < 0 { '-' } else { '+' };
        let offset = self.utc_offset.unsigned_abs();
        format!("@{} {sign}{:02}{:02}", self.time, offset / 60, offset % 60)
    }
}

/// What a commit contains.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(export)]
pub enum CommitContent {
    #[default]
    Staged,
    /// All changes of tracked files, staged or not.
    AllTracked,
    /// The current state of these files only, which must be tracked or staged. What else is staged
    /// remains so. Not possible during a merge.
    Paths { paths: Vec<RepoPath> },
    /// Nothing, even if something is staged: to amend only the message, for instance.
    Nothing,
}

/// How to tidy the message.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MessageCleanup {
    /// Removes trailing spaces and superfluous empty lines. Lines starting with `#` are kept.
    #[default]
    Whitespace,
    /// Also removes comments. For messages written from a template that contains some.
    Comments,
    Verbatim,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct CommitOptions {
    /// If not given: the previous message when amending, otherwise the one git prepared for the
    /// merge, cherry-pick or revert in progress.
    pub message: Option<String>,
    #[ts(as = "Option<_>", optional)]
    pub cleanup: MessageCleanup,
    #[ts(as = "Option<_>", optional)]
    pub content: CommitContent,
    /// Replaces the last commit. **Destructive.**
    #[ts(as = "Option<_>", optional)]
    pub amend: bool,
    /// Adds a `Signed-off-by` trailer with the identity of the user.
    #[ts(as = "Option<_>", optional)]
    pub signoff: bool,
    /// Added with `Co-authored-by` trailers.
    #[ts(as = "Option<_>", optional)]
    pub co_authors: Vec<CommitIdentity>,
    #[ts(as = "Option<_>", optional)]
    pub trailers: Vec<Trailer>,
    #[ts(as = "Option<_>", optional)]
    pub signing: Signing,
    /// The user if not given, or the author of the commit being amended or applied.
    pub author: Option<CommitIdentity>,
    pub author_date: Option<CommitDate>,
    pub committer_date: Option<CommitDate>,
    /// When amending, makes the user the author, now.
    #[ts(as = "Option<_>", optional)]
    pub reset_author: bool,
    /// Commits even if nothing changes. Otherwise fails with
    /// [`NothingToCommit`](crate::GitErrorKind::NothingToCommit).
    #[ts(as = "Option<_>", optional)]
    pub allow_empty: bool,
    #[ts(as = "Option<_>", optional)]
    pub allow_empty_message: bool,
    /// Skips the `pre-commit`, `pre-merge-commit` and `commit-msg` hooks.
    #[ts(as = "Option<_>", optional)]
    pub no_verify: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CommitResult {
    pub oid: String,
    /// What the hooks printed, along with the warnings of git.
    pub output: String,
}

/// Commits. Also concludes a merge, or the cherry-pick or revert of a single commit.
///
/// If a hook refuses, fails with [`HookFailed`](crate::GitErrorKind::HookFailed), and
/// [`GitError::stderr`] is what the hook printed. **Destructive** when amending.
pub async fn commit(git: &Git, options: &CommitOptions) -> Result<CommitResult> {
    let has_trailers =
        options.signoff || !options.co_authors.is_empty() || !options.trailers.is_empty();
    let message = match &options.message {
        Some(message) => Some(no_nul("the message", message)?.to_owned()),
        // Git would ignore the last lines of the message when adding trailers, if they looked like
        // comments.
        None if options.amend && has_trailers => {
            let head = log::with_messages(git, ["HEAD"]).await?;
            head.into_iter().next().map(|(_, message)| message)
        }
        None if options.amend => None,
        None => Some(
            prepared_message(git)
                .await?
                .ok_or_else(|| GitError::invalid("a commit needs a message"))?
                .message,
        ),
    };
    if message.as_ref().is_some_and(|text| text.trim().is_empty()) && !options.allow_empty_message {
        return Err(GitError::invalid("the message is empty"));
    }

    let mut git = unattended(git);
    if options.cleanup != MessageCleanup::Comments
        && let Some(message) = &message
    {
        git = git.with_config("core.commentChar", unused_comment_character(message));
    }
    let mut cmd = git
        // Trailers of these options must be added whatever the user configured for his own.
        .with_config("trailer.separators", ":")
        .with_config("trailer.ifExists", "addIfDifferent")
        .with_config("trailer.ifMissing", "add")
        .write("commit")
        .arg("--quiet")
        .arg_if(options.amend, "--amend")
        .arg_if(options.signoff, "--signoff")
        .arg_if(options.reset_author, "--reset-author")
        .arg_if(options.allow_empty, "--allow-empty")
        .arg_if(options.allow_empty_message, "--allow-empty-message")
        .arg_if(options.no_verify, "--no-verify")
        .args(options.signing.arg()?);
    if let Some(author) = &options.author {
        cmd = cmd.arg(format!("--author={}", author.format()?));
    }
    cmd = cmd.opt("--date=", options.author_date.map(CommitDate::format));
    if let Some(date) = options.committer_date {
        cmd = cmd.env("GIT_COMMITTER_DATE", date.format());
    }
    for author in &options.co_authors {
        cmd = cmd.arg(format!("--trailer=Co-authored-by: {}", author.format()?));
    }
    for trailer in &options.trailers {
        cmd = cmd.arg(format!("--trailer={}", format_trailer(trailer)?));
    }

    let mut takes_stdin = false;
    cmd = match &options.content {
        CommitContent::Staged => cmd,
        CommitContent::AllTracked => cmd.arg("--all"),
        CommitContent::Paths { paths } if paths.is_empty() => {
            return Err(GitError::invalid("no file is selected"));
        }
        CommitContent::Paths { paths } => {
            takes_stdin = true;
            cmd.arg("--only").paths_from_stdin(paths)
        }
        CommitContent::Nothing => cmd.arg("--only"),
    };
    cmd = match message {
        None => cmd.args(["--no-edit", "--cleanup=verbatim"]),
        Some(message) => {
            let cmd = cmd.arg(match options.cleanup {
                MessageCleanup::Whitespace => "--cleanup=whitespace",
                MessageCleanup::Comments => "--cleanup=strip",
                MessageCleanup::Verbatim => "--cleanup=verbatim",
            });
            if takes_stdin {
                cmd.arg(format!("--message={message}"))
            } else {
                cmd.arg("--file=-").stdin(message)
            }
        }
    };
    let output = cmd.run().await?.stderr.trim().to_owned();
    Ok(CommitResult {
        oid: repo::resolve(&git, &Revision::head()).await?,
        output,
    })
}

/// A character that starts no line of the message, among those git itself would choose from.
fn unused_comment_character(message: &str) -> &'static str {
    ["#", ";", "@", "!", "$", "%", "^", "&", "|", ":"]
        .into_iter()
        .find(|character| !message.lines().any(|line| line.starts_with(character)))
        .unwrap_or("#")
}

fn format_trailer(trailer: &Trailer) -> Result<String> {
    let Trailer { key, value } = trailer;
    let is_key = !key.is_empty()
        && !key.starts_with('-')
        && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    if !is_key || value.trim().is_empty() || value.chars().any(char::is_control) {
        return Err(GitError::invalid(format!(
            "invalid trailer '{}: {}'",
            key.escape_debug(),
            value.escape_debug()
        )));
    }
    Ok(format!("{key}: {}", value.trim()))
}

/// What a later rebase with `autosquash` does with the new commit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(export)]
pub enum FixupKind {
    /// Adds the changes to the target, whose message remains.
    Fixup,
    /// Adds the changes and the message of the options, if any.
    Squash,
    /// Adds the changes, and replaces the message of the target.
    Amend { message: String },
    /// Only replaces the message of the target. What is staged remains so.
    Reword { message: String },
}

/// Commits a correction to an older commit, to be melded into it by a rebase with
/// [`autosquash`](crate::rebase::RebaseOptions::autosquash).
pub async fn fixup(
    git: &Git,
    target: &Revision,
    kind: &FixupKind,
    options: &CommitOptions,
) -> Result<CommitResult> {
    if options.amend {
        return Err(GitError::invalid(
            "a correction of an older commit is a new commit",
        ));
    }
    let subject = git
        .read("log")
        .args(["--no-walk", "--format=%s", "--encoding=UTF-8"])
        .rev(target.peeled())
        .paths([])
        .run()
        .await?
        .text();
    let (prefix, body) = match kind {
        FixupKind::Fixup => ("fixup!", options.message.as_deref()),
        FixupKind::Squash => ("squash!", options.message.as_deref()),
        FixupKind::Amend { message } | FixupKind::Reword { message } => {
            clean(message)?; // Refuses an empty one.
            ("amend!", Some(message.as_str()))
        }
    };
    let mut options = CommitOptions {
        message: Some(format!(
            "{prefix} {subject}\n\n{}",
            body.unwrap_or_default()
        )),
        ..options.clone()
    };
    if matches!(kind, FixupKind::Reword { .. }) {
        options.content = CommitContent::Nothing;
        options.allow_empty = true;
    }
    commit(git, &options).await
}

/// Where a prepared message comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MessageSource {
    Merge,
    /// The messages of the commits squashed by a merge.
    Squash,
    CherryPick,
    Revert,
    /// A cherry-pick or revert that was asked not to commit.
    NotCommitted,
}

/// The message git proposes for the next commit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PreparedMessage {
    /// Without the comments git adds about conflicts, nor the final line break.
    pub message: String,
    pub source: MessageSource,
}

/// The message git prepared while merging, squashing, picking or reverting, if any.
pub async fn prepared_message(git: &Git) -> Result<Option<PreparedMessage>> {
    let git_dir = repo::git_dir(git).await?;
    let squash = read_state(&git_dir, "SQUASH_MSG");
    let merge = read_state(&git_dir, "MERGE_MSG");
    let has_ref = async |name: &str| -> Result<bool> {
        let commit = repo::try_resolve(git, &Revision::new(name)?).await?;
        Ok(commit.is_some())
    };
    let source = if git_dir.join("MERGE_HEAD").exists() {
        MessageSource::Merge
    } else if has_ref("CHERRY_PICK_HEAD").await? {
        MessageSource::CherryPick
    } else if has_ref("REVERT_HEAD").await? {
        MessageSource::Revert
    } else if squash.is_some() {
        MessageSource::Squash
    } else {
        MessageSource::NotCommitted
    };
    let message = squash.unwrap_or_default() + &merge.unwrap_or_default();
    let message = clean(without_conflict_notes(&message)).unwrap_or_default();
    let message = message.trim_end().to_owned();
    Ok((!message.is_empty()).then_some(PreparedMessage { message, source }))
}

/// The content of the file set as `commit.template`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MessageTemplate {
    pub text: String,
    /// What starts a line of comment, which [`MessageCleanup::Comments`] removes.
    pub comment_prefix: String,
}

/// The configured template of messages. `None` if there is none, or if its file does not exist.
pub async fn message_template(git: &Git) -> Result<Option<MessageTemplate>> {
    let Some(path) = config(git, "path", "commit.template").await? else {
        return Ok(None);
    };
    let path = PathBuf::from(os_string_from_bytes(path)?);
    // Relative to the root of the worktree.
    let Ok(content) = std::fs::read(git.cwd().join(path)) else {
        return Ok(None);
    };
    // The same setting has two names since git 2.45.
    let mut prefix = config(git, "", "core.commentString").await?;
    if prefix.is_none() {
        prefix = config(git, "", "core.commentChar").await?;
    }
    Ok(Some(MessageTemplate {
        text: text::lossy(&content),
        comment_prefix: prefix
            .map(|prefix| text::lossy(&prefix))
            .filter(|prefix| !prefix.is_empty() && prefix != "auto")
            .unwrap_or_else(|| "#".to_owned()),
    }))
}

/// The messages of the last commits, most recent first and without duplicates, to reuse one.
pub async fn recent_messages(git: &Git, count: u32, only_mine: bool) -> Result<Vec<String>> {
    if repo::try_resolve(git, &Revision::head()).await?.is_none() {
        return Ok(Vec::new());
    }
    let email = if only_mine {
        config(git, "", "user.email").await?
    } else {
        None
    };
    let output = git
        .read("log")
        .args(["-z", "--format=%B", "--encoding=UTF-8", "--fixed-strings"])
        .arg(format!("--max-count={count}"))
        .opt(
            "--author=",
            email.map(|email| format!("<{}>", text::lossy(&email))),
        )
        .rev("HEAD")
        .paths([])
        .run()
        .await?;
    let mut messages: Vec<String> = Vec::new();
    for message in output.nul_fields() {
        let message = text::lossy(message).trim_end().to_owned();
        if !message.is_empty() && !messages.contains(&message) {
            messages.push(message);
        }
    }
    Ok(messages)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum SigningFormat {
    OpenPgp,
    X509,
    Ssh,
}

/// Why signing cannot work as configured.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum SigningProblem {
    /// SSH signing needs `user.signingKey`, or `gpg.ssh.defaultKeyCommand`. The other formats
    /// choose a key from the address of the user.
    KeyMissing,
    /// `user.signingKey` is a path, and there is no such file.
    KeyFileNotFound,
}

/// How commits and tags are signed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SigningConfig {
    /// Commits are signed unless asked otherwise.
    pub signs_commits: bool,
    pub signs_tags: bool,
    pub format: SigningFormat,
    pub key: Option<String>,
    /// The program that signs, if it is not the default one.
    pub program: Option<String>,
    /// What can be told without trying. A key that is locked, expired or missing from the keyring
    /// is only known when signing, which fails with [`SigningFailed`](crate::GitErrorKind::SigningFailed).
    pub problem: Option<SigningProblem>,
}

pub async fn signing_config(git: &Git) -> Result<SigningConfig> {
    let string = async |key: &str| -> Result<Option<String>> {
        let value = config(git, "", key).await?;
        Ok(value
            .map(|value| text::lossy(&value))
            .filter(|value| !value.is_empty()))
    };
    let flag = async |key: &str| -> Result<bool> {
        Ok(config(git, "bool", key).await?.as_deref() == Some(b"true"))
    };
    let format = match string("gpg.format").await?.as_deref() {
        Some("ssh") => SigningFormat::Ssh,
        Some("x509") => SigningFormat::X509,
        _ => SigningFormat::OpenPgp,
    };
    let key = string("user.signingKey").await?;
    let program = match format {
        SigningFormat::Ssh => string("gpg.ssh.program").await?,
        SigningFormat::X509 => string("gpg.x509.program").await?,
        SigningFormat::OpenPgp => match string("gpg.openpgp.program").await? {
            Some(program) => Some(program),
            None => string("gpg.program").await?,
        },
    };
    let problem = if format != SigningFormat::Ssh {
        None
    } else if let Some(key) = &key {
        let is_literal = key.starts_with("key::") || key.starts_with("ssh-");
        let path = config(git, "path", "user.signingKey").await?;
        let exists = match path {
            Some(path) => git
                .cwd()
                .join(PathBuf::from(os_string_from_bytes(path)?))
                .is_file(),
            None => false,
        };
        (!is_literal && !exists).then_some(SigningProblem::KeyFileNotFound)
    } else {
        string("gpg.ssh.defaultKeyCommand")
            .await?
            .is_none()
            .then_some(SigningProblem::KeyMissing)
    };
    Ok(SigningConfig {
        signs_commits: flag("commit.gpgSign").await?,
        signs_tags: flag("tag.gpgSign").await?,
        format,
        key,
        program,
        problem,
    })
}

/// The effective value of a setting, interpreted as `kind` unless it is empty.
async fn config(git: &Git, kind: &str, key: &str) -> Result<Option<Vec<u8>>> {
    let output = git
        .read("config")
        .arg("--null")
        .arg_if(!kind.is_empty(), format!("--type={kind}"))
        .args(["--get", key])
        .ok_codes(&[0, 1])
        .run()
        .await?;
    Ok(output
        .success()
        .then(|| output.nul_fields().next().unwrap_or_default().to_vec()))
}

/// A commit with the content of another one, given as its parent, and this message. In a rebase,
/// `fixup -C` with this commit only changes the message.
pub(crate) async fn message_only(git: &Git, parent: &str, message: &str) -> Result<String> {
    let tree = format!("{parent}^{{tree}}");
    commit_tree(git, &tree, &[parent.to_owned()], message).await
}

/// Creates a commit that no ref leads to.
pub(crate) async fn commit_tree(
    git: &Git,
    tree: &str,
    parents: &[String],
    message: &str,
) -> Result<String> {
    // The tree must come before the options.
    let mut cmd = unattended(git).read("commit-tree").arg(tree);
    for parent in parents {
        cmd = cmd.arg("-p").arg(parent);
    }
    let output = cmd
        .args(["--no-gpg-sign", "-F", "-"])
        .stdin(message)
        .run()
        .await?;
    Ok(output.text())
}
