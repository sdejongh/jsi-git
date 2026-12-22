//! Patches and mail: `format-patch`, `am`, `apply`, `request-pull`, `send-email`, `imap-send`,
//! `quiltimport`.
//!
//! **Destructive**: [`apply`] and [`am`] change the worktree, the index or the branch, and
//! [`am_abort`] and [`am_skip`] lose the resolution in progress. The caller takes a restore point
//! first.
//!
//! **Runs programs** configured by the user: [`am`] and [`am_continue`] run the `applypatch` hooks;
//! [`request_pull`] contacts the remote; [`preview_email`] and [`send_email`] run
//! `sendemail.smtpServer` when it is a path, `sendmailCmd`, `toCmd`, `headerCmd` and the
//! `sendemail-validate` hook; [`imap_send`] runs `imap.tunnel`.
//!
//! **Mail leaves the machine only** through [`send_email`] and [`imap_send`].

use std::{
    collections::hash_map::DefaultHasher,
    fs,
    hash::{Hash, Hasher},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, GitErrorKind, Result},
    path::RepoPath,
    repo::{self, Operation, OperationKind},
    runner::{Cmd, Git},
    system, text,
    validate::{RemoteUrl, Revision, RevisionRange, checked_string, no_nul},
};

checked_string!(
    /// A mail address: `user@host` or `Name <user@host>`. One only.
    EmailAddress,
    "mail address",
    |address| {
        if address.starts_with('-') {
            return Err("it cannot start with '-'");
        }
        if address.chars().any(char::is_control) || address.contains(',') {
            return Err("it contains a control character or a comma");
        }
        let bare = bare_address(address);
        match bare.split_once('@') {
            Some((user, host))
                if !user.is_empty() && !host.is_empty() && !bare.contains([' ', '<', '>']) =>
            {
                Ok(())
            }
            _ => Err("a full address is expected, not an alias"),
        }
    }
);

/// `a@b` from `Name <a@b>`, in lower case.
fn bare_address(address: &str) -> String {
    let address = address.trim();
    let inner = address
        .rsplit_once('<')
        .and_then(|(_, rest)| rest.split_once('>'))
        .map_or(address, |(inner, _)| inner);
    inner.trim().to_lowercase()
}

/// Which commits become patches.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum PatchSelection {
    Range {
        range: RevisionRange,
    },
    /// The last `count` commits that lead to a revision.
    Last {
        revision: Revision,
        count: u32,
    },
    /// Everything that leads to a revision, from the first commit.
    Root {
        revision: Revision,
    },
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct FormatPatchOptions {
    #[ts(as = "Option<_>", optional)]
    pub cover_letter: bool,
    /// Each mail replies to the first one.
    #[ts(as = "Option<_>", optional)]
    pub thread: bool,
    #[ts(as = "Option<_>", optional)]
    pub signoff: bool,
    /// Instead of `PATCH`.
    pub subject_prefix: Option<String>,
    /// `v2`, `v3`... of a series.
    pub reroll_count: Option<u32>,
    pub in_reply_to: Option<String>,
    /// Records the commit the series applies to.
    pub base: Option<Revision>,
}

/// Writes one file per commit in `directory`, and returns their paths in order. Merges are left
/// out. Existing files with the same names are replaced.
pub async fn format_patch(
    git: &Git,
    selection: &PatchSelection,
    directory: &Path,
    options: &FormatPatchOptions,
) -> Result<Vec<String>> {
    system::absolute(directory)?;
    let directory = directory
        .to_str()
        .ok_or_else(|| GitError::invalid("the directory name is not valid UTF-8"))?
        .trim_end_matches(['/', '\\']);
    let mut cmd = git
        .write("format-patch")
        // Whatever the `format.*` settings say.
        .args([
            "--no-to",
            "--no-cc",
            "--no-add-header",
            "--no-attach",
            "--no-notes",
            "--suffix=.patch",
            "--filename-max-length=64",
        ])
        .arg(format!("--output-directory={directory}"))
        .arg(if options.cover_letter {
            "--cover-letter"
        } else {
            "--no-cover-letter"
        })
        .arg(if options.thread {
            "--thread=shallow"
        } else {
            "--no-thread"
        })
        .arg(if options.signoff {
            "--signoff"
        } else {
            "--no-signoff"
        })
        .opt("--reroll-count=", options.reroll_count)
        .opt("--base=", options.base.as_ref());
    if options.base.is_none() {
        cmd = cmd.arg("--no-base");
    }
    let prefix = options.subject_prefix.as_deref().unwrap_or("PATCH");
    cmd = cmd.arg(format!(
        "--subject-prefix={}",
        no_nul("the prefix", prefix)?
    ));
    if let Some(id) = &options.in_reply_to {
        cmd = cmd.arg(format!("--in-reply-to={}", no_nul("the message id", id)?));
    }
    cmd = match selection {
        PatchSelection::Range { range } => cmd.rev(range.to_string()),
        PatchSelection::Last { count: 0, .. } => {
            return Err(GitError::invalid("the number of commits must be positive"));
        }
        PatchSelection::Last { revision, count } => cmd.arg(format!("-{count}")).rev(revision),
        PatchSelection::Root { revision } => cmd.arg("--root").rev(revision),
    };
    let output = cmd.run().await?;
    // The directory can contain line breaks, the file names cannot.
    let start = format!("{directory}/");
    let printed = text::lossy(&output.stdout);
    Ok(printed
        .split(&start)
        .filter_map(|part| part.lines().next())
        .filter(|name| !name.is_empty())
        .map(|name| format!("{start}{name}"))
        .collect())
}

/// A patch to apply: files, or text pasted by the user.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum PatchSource {
    /// Absolute paths.
    Files {
        paths: Vec<String>,
    },
    Text {
        content: String,
    },
}

impl PatchSource {
    fn feed(&self, mut cmd: Cmd) -> Result<Cmd> {
        match self {
            Self::Files { paths } => {
                if paths.is_empty() {
                    return Err(GitError::invalid("no patch was given"));
                }
                for path in paths {
                    cmd = cmd.rev(system::absolute(path.as_ref())?);
                }
                Ok(cmd)
            }
            Self::Text { content } => Ok(cmd.stdin(content.as_bytes())),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ApplyTarget {
    #[default]
    Worktree,
    /// The index only.
    Index,
    Both,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct ApplyOptions {
    #[ts(as = "Option<_>", optional)]
    pub target: ApplyTarget,
    /// Undoes the patch.
    #[ts(as = "Option<_>", optional)]
    pub reverse: bool,
    /// Merges when the context does not match, leaving conflicts. Implies the index.
    #[ts(as = "Option<_>", optional)]
    pub three_way: bool,
    /// Applies what can be, and writes the rest in `.rej` files.
    #[ts(as = "Option<_>", optional)]
    pub reject: bool,
    /// Removes this many leading directories from the paths, 1 by default.
    pub strip: Option<u32>,
}

fn apply_command(cmd: Cmd, options: &ApplyOptions) -> Cmd {
    cmd.config("apply.ignoreWhitespace", "no")
        .arg("--whitespace=nowarn")
        .arg_if(options.reverse, "--reverse")
        .arg_if(options.three_way, "--3way")
        .arg_if(options.reject, "--reject")
        .arg_if(options.target == ApplyTarget::Index, "--cached")
        .arg_if(options.target == ApplyTarget::Both, "--index")
        .opt("-p", options.strip)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PatchedFile {
    pub path: RepoPath,
    /// `None` for a binary file.
    pub added: Option<u32>,
    pub removed: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PatchCheck {
    pub files: Vec<PatchedFile>,
    pub applies: bool,
    /// What git says when it does not.
    pub problem: Option<String>,
}

/// What a patch touches, and whether it applies. Changes nothing.
pub async fn check(git: &Git, source: &PatchSource, options: &ApplyOptions) -> Result<PatchCheck> {
    // `apply.whitespace=error` would refuse to even list the files.
    let stat = git
        .read("apply")
        .args(["--numstat", "-z", "--whitespace=nowarn"]);
    let stat = stat.opt("-p", options.strip);
    let stat = source.feed(stat)?.run().await?;
    let mut files = Vec::new();
    for record in stat.nul_fields() {
        let mut parts = record.splitn(3, |byte| *byte == b'\t');
        let (Some(added), Some(removed), Some(path)) = (parts.next(), parts.next(), parts.next())
        else {
            return Err(GitError::parse("the patch", text::lossy(record)));
        };
        let count = |field: &[u8]| std::str::from_utf8(field).ok()?.parse().ok();
        files.push(PatchedFile {
            path: RepoPath::from_git(path),
            added: count(added),
            removed: count(removed),
        });
    }
    // `--reject` changes files even with `--check`.
    let options = ApplyOptions {
        reject: false,
        ..options.clone()
    };
    let cmd = apply_command(git.read("apply").arg("--check"), &options);
    let output = source.feed(cmd)?.output().await?;
    Ok(PatchCheck {
        files,
        applies: output.success(),
        problem: (!output.success()).then(|| output.stderr.trim().to_owned()),
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ApplyOutcome {
    Applied,
    /// A three-way merge left conflicts in the index.
    Conflicts,
    /// Some hunks are in `.rej` files.
    Rejected,
}

/// Applies a patch to the worktree or the index, without committing. **Destructive.**
pub async fn apply(
    git: &Git,
    source: &PatchSource,
    options: &ApplyOptions,
) -> Result<ApplyOutcome> {
    let cmd = apply_command(git.write("apply"), options);
    let output = source.feed(cmd)?.output().await?;
    if output.success() {
        return Ok(ApplyOutcome::Applied);
    }
    if options.three_way {
        let unmerged = git
            .read("ls-files")
            .args(["--unmerged", "-z"])
            .run()
            .await?;
        if !unmerged.stdout.is_empty() {
            return Ok(ApplyOutcome::Conflicts);
        }
    }
    // The exit code is the same if nothing could be applied. Same words from git 2.40 to 2.98.
    if options.reject && output.stderr.contains("Rejected hunk") {
        return Ok(ApplyOutcome::Rejected);
    }
    Err(GitError::from_exit(
        "apply",
        "git apply".to_owned(),
        output.exit_code,
        "",
        &output.stderr,
    ))
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct AmOptions {
    #[ts(as = "Option<_>", optional)]
    pub three_way: bool,
    #[ts(as = "Option<_>", optional)]
    pub signoff: bool,
    #[ts(as = "Option<_>", optional)]
    pub keep_cr: bool,
    /// Does not run the hooks.
    #[ts(as = "Option<_>", optional)]
    pub no_verify: bool,
}

/// How a series of patches ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum AmOutcome {
    Completed,
    /// Resolve, then continue, skip or abort.
    Stopped {
        operation: Operation,
        message: String,
    },
}

async fn am_in_progress(git: &Git) -> Result<Option<Operation>> {
    Ok(repo::operations(git)
        .await?
        .into_iter()
        .find(|operation| operation.kind == OperationKind::ApplyMailbox))
}

async fn run_am(git: &Git, cmd: Cmd) -> Result<AmOutcome> {
    let output = cmd.output().await?;
    if output.success() {
        return Ok(AmOutcome::Completed);
    }
    let mut message = text::lossy(&output.stdout);
    message.push_str(&output.stderr);
    if let Some(operation) = am_in_progress(git).await? {
        return Ok(AmOutcome::Stopped {
            operation,
            message: message.trim().to_owned(),
        });
    }
    Err(GitError::from_exit(
        "am",
        "git am".to_owned(),
        output.exit_code,
        &text::lossy(&output.stdout),
        &output.stderr,
    ))
}

/// Commits the patches of mails or `format-patch` files. **Destructive.**
pub async fn am(git: &Git, source: &PatchSource, options: &AmOptions) -> Result<AmOutcome> {
    if !repo::operations(git).await?.is_empty() {
        return Err(GitError::new(
            GitErrorKind::OperationInProgress,
            "finish the operation in progress first",
        ));
    }
    let cmd = git
        .write("am")
        .arg(if options.three_way {
            "--3way"
        } else {
            "--no-3way"
        })
        .arg(if options.keep_cr {
            "--keep-cr"
        } else {
            "--no-keep-cr"
        })
        .arg_if(options.signoff, "--signoff")
        .arg_if(options.no_verify, "--no-verify");
    run_am(git, source.feed(cmd)?).await
}

/// After the conflicts are resolved and staged.
pub async fn am_continue(git: &Git) -> Result<AmOutcome> {
    run_am(git, git.write("am").arg("--continue")).await
}

/// Leaves out the current patch. **Destructive.**
pub async fn am_skip(git: &Git) -> Result<AmOutcome> {
    run_am(git, git.write("am").arg("--skip")).await
}

/// Goes back to before the series. **Destructive.**
pub async fn am_abort(git: &Git) -> Result<()> {
    git.write("am").arg("--abort").run().await?;
    Ok(())
}

/// Forgets the series and keeps what was committed.
pub async fn am_quit(git: &Git) -> Result<()> {
    git.write("am").arg("--quit").run().await?;
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PullRequestText {
    /// The message to send to the maintainer.
    pub text: String,
    /// Such as a commit that was not found at the address.
    pub warning: Option<String>,
}

/// Writes the request to pull what is between `start` and `end` (HEAD by default) from `url`, which
/// is contacted to check that it has it.
pub async fn request_pull(
    git: &Git,
    start: &Revision,
    url: &RemoteUrl,
    end: Option<&Revision>,
) -> Result<PullRequestText> {
    let mut cmd = git
        .read("request-pull")
        .revs([start.as_str(), url.as_str()]);
    if let Some(end) = end {
        cmd = cmd.rev(end);
    }
    let output = cmd.output().await?;
    let body = text::lossy(&output.stdout);
    if body.trim().is_empty() {
        return Err(GitError::from_exit(
            "request-pull",
            "git request-pull".to_owned(),
            output.exit_code,
            "",
            &output.stderr,
        ));
    }
    Ok(PullRequestText {
        text: body,
        warning: (!output.success()).then(|| output.stderr.trim().to_owned()),
    })
}

/// A mail of patches. Every recipient comes from here: those of the configuration and of the
/// patches are not used.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct EmailRequest {
    /// Absolute paths of patch files.
    #[ts(as = "Option<_>", optional)]
    pub patches: Vec<String>,
    #[ts(as = "Option<_>", optional)]
    pub to: Vec<EmailAddress>,
    #[ts(as = "Option<_>", optional)]
    pub cc: Vec<EmailAddress>,
    #[ts(as = "Option<_>", optional)]
    pub bcc: Vec<EmailAddress>,
    /// The identity of the configuration by default.
    pub from: Option<EmailAddress>,
    pub in_reply_to: Option<String>,
}

/// The result of a dry run, to show before sending.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EmailPreview {
    /// What `send-email --dry-run` prints.
    pub transcript: String,
    /// Addresses that would receive mail.
    pub recipients: Vec<String>,
    /// To give to [`send_email`], which refuses if the request or a patch changed.
    pub confirmation: String,
}

async fn require_subcommand(git: &Git, name: &str) -> Result<()> {
    if git.has_subcommand(name).await? {
        return Ok(());
    }
    Err(GitError::new(
        GitErrorKind::Unsupported,
        format!("'git {name}' is not installed"),
    ))
}

fn email_command(git: &Git, request: &EmailRequest) -> Result<Cmd> {
    if request.to.is_empty() && request.cc.is_empty() && request.bcc.is_empty() {
        return Err(GitError::invalid("no recipient was given"));
    }
    if request.patches.is_empty() {
        return Err(GitError::invalid("no patch was given"));
    }
    let mut cmd = git.write("send-email").args([
        "--confirm=never",
        "--no-to",
        "--no-cc",
        "--no-bcc",
        "--suppress-cc=all",
        "--no-annotate",
        "--no-chain-reply-to",
        "--no-format-patch",
    ]);
    for (option, addresses) in [
        ("--to=", &request.to),
        ("--cc=", &request.cc),
        ("--bcc=", &request.bcc),
    ] {
        for address in addresses {
            cmd = cmd.arg(format!("{option}{address}"));
        }
    }
    cmd = cmd.opt("--from=", request.from.as_ref());
    if let Some(id) = &request.in_reply_to {
        cmd = cmd.arg(format!("--in-reply-to={}", no_nul("the message id", id)?));
    }
    for patch in &request.patches {
        let path = system::absolute(patch.as_ref())?;
        if !path.is_file() {
            return Err(GitError::new(
                GitErrorKind::PathNotFound,
                format!("'{patch}' is not a file"),
            ));
        }
        cmd = cmd.rev(path);
    }
    Ok(cmd)
}

fn confirmation(request: &EmailRequest) -> Result<String> {
    let mut hasher = DefaultHasher::new();
    request.patches.hash(&mut hasher);
    for patch in &request.patches {
        fs::read(patch)?.hash(&mut hasher);
    }
    (&request.to, &request.cc, &request.bcc, &request.from).hash(&mut hasher);
    request.in_reply_to.hash(&mut hasher);
    Ok(format!("{:016x}", hasher.finish()))
}

/// The envelope recipients of a dry run: `RCPT TO:<a>` lines with SMTP, the arguments after `-i`
/// with a sendmail program.
fn envelope_recipients(transcript: &str) -> Vec<String> {
    let mut found = Vec::new();
    for line in transcript.lines() {
        if let Some(rest) = line.strip_prefix("RCPT TO:") {
            found.push(bare_address(rest));
        } else if let Some(rest) = line.strip_prefix("Sendmail: ")
            && let Some((_, addresses)) = rest.rsplit_once(" -i ")
        {
            found.extend(addresses.split_whitespace().map(bare_address));
        }
    }
    found.sort();
    found.dedup();
    found
}

/// Refuses unless the dry run names recipients, all of them given by the user.
fn check_recipients(request: &EmailRequest, transcript: &str) -> Result<Vec<String>> {
    let allowed: Vec<String> = [&request.to, &request.cc, &request.bcc]
        .into_iter()
        .flatten()
        .map(|address| bare_address(address.as_str()))
        .collect();
    let found = envelope_recipients(transcript);
    if found.is_empty() {
        return Err(GitError::new(
            GitErrorKind::Parse,
            "cannot tell from the dry run who would receive the mail; nothing was sent",
        ));
    }
    if let Some(other) = found.iter().find(|address| !allowed.contains(address)) {
        return Err(GitError::invalid(format!(
            "the configuration would also send to '{other}', which was not asked for; nothing was \
             sent"
        )));
    }
    Ok(found)
}

/// A dry run of [`send_email`]: nothing is sent.
pub async fn preview_email(git: &Git, request: &EmailRequest) -> Result<EmailPreview> {
    require_subcommand(git, "send-email").await?;
    let confirmation = confirmation(request)?;
    let output = email_command(git, request)?.arg("--dry-run").run().await?;
    let transcript = text::lossy(&output.stdout);
    Ok(EmailPreview {
        recipients: check_recipients(request, &transcript)?,
        transcript,
        confirmation,
    })
}

/// **Sends mail.** `confirmed` is that of the [`preview_email`] the user accepted. A new dry run
/// checks the recipients again before sending. Returns what git prints.
pub async fn send_email(git: &Git, request: &EmailRequest, confirmed: &str) -> Result<String> {
    let preview = preview_email(git, request).await?;
    if preview.confirmation != confirmed {
        return Err(GitError::new(
            GitErrorKind::StaleDiff,
            "the mail changed since it was previewed; nothing was sent",
        ));
    }
    let output = email_command(git, request)?.run().await?;
    Ok(text::lossy(&output.stdout))
}

/// **Uploads mail** to the drafts folder configured in `imap.*`, from a mailbox such as
/// `format-patch --stdout` produces. Nothing is delivered to recipients.
pub async fn imap_send(git: &Git, mailbox: Vec<u8>) -> Result<()> {
    require_subcommand(git, "imap-send").await?;
    git.write("imap-send").stdin(mailbox).run().await?;
    Ok(())
}

/// The mailbox of a set of patch files, for [`imap_send`].
pub fn mailbox_of(patches: &[PathBuf]) -> Result<Vec<u8>> {
    let mut mailbox = Vec::new();
    for patch in patches {
        mailbox.extend(fs::read(system::absolute(patch)?)?);
    }
    Ok(mailbox)
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct QuiltImportOptions {
    /// Directory of the patches, absolute.
    #[ts(as = "Option<_>", optional)]
    pub patches: String,
    /// The `series` file of the directory by default.
    pub series: Option<String>,
    /// For the patches that do not name their author.
    pub author: Option<String>,
    /// Keeps `[...]` in subjects.
    #[ts(as = "Option<_>", optional)]
    pub keep_non_patch: bool,
    /// Only checks the patches.
    #[ts(as = "Option<_>", optional)]
    pub dry_run: bool,
}

/// Commits a quilt patch series on the current branch. **Destructive** unless a dry run.
pub async fn quiltimport(git: &Git, options: &QuiltImportOptions) -> Result<String> {
    require_subcommand(git, "quiltimport").await?;
    system::absolute(options.patches.as_ref())?;
    let mut cmd = git
        .write("quiltimport")
        .arg_if(options.dry_run, "--dry-run")
        .arg_if(options.keep_non_patch, "--keep-non-patch")
        .arg("--patches")
        .arg(no_nul("the directory", &options.patches)?);
    if let Some(series) = &options.series {
        system::absolute(series.as_ref())?;
        cmd = cmd.arg("--series").arg(no_nul("the series", series)?);
    }
    if let Some(author) = &options.author {
        cmd = cmd.arg("--author").arg(no_nul("the author", author)?);
    }
    let output = cmd.run().await?;
    Ok(text::lossy(&output.stdout))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(to: &str) -> EmailRequest {
        EmailRequest {
            to: vec![EmailAddress::new(to).unwrap()],
            ..EmailRequest::default()
        }
    }

    #[test]
    fn only_the_given_recipients_are_accepted() {
        let request = request("Ada <ADA@example.org>");
        let smtp = "Server: mail\nMAIL FROM:<me@x.org>\nRCPT TO:<ada@example.org>\n";
        let program = "Sendmail: /usr/bin/send it -i ada@example.org\n";
        for transcript in [smtp, program] {
            assert_eq!(
                check_recipients(&request, transcript).unwrap(),
                ["ada@example.org"]
            );
        }
        for transcript in [
            "",
            "To: ada@example.org\n",
            "RCPT TO:<ada@example.org>\nRCPT TO:<evil@x.org>\n",
            "Sendmail: /s -i ada@example.org evil@x.org\n",
        ] {
            assert!(
                check_recipients(&request, transcript).is_err(),
                "{transcript}"
            );
        }
    }

    #[test]
    fn addresses() {
        for ok in ["a@b.c", "A B <a@b.c>"] {
            assert!(EmailAddress::new(ok).is_ok(), "{ok}");
        }
        for bad in ["alias", "a@b,c@d", "-a@b", "a@b\nc@d", "a b@c", "@b", "a@"] {
            assert!(EmailAddress::new(bad).is_err(), "{bad}");
        }
    }
}
