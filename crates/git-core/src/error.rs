//! The error type of the whole crate, and the classification of git failures.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub type Result<T, E = GitError> = std::result::Result<T, E>;

/// What went wrong, in terms the UI can explain and offer a fix for.
///
/// Add a variant only if the UI would react differently to it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum GitErrorKind {
    // Environment
    GitNotFound,
    GitTooOld,
    DirectoryNotFound,
    NotARepository,
    /// `safe.directory` refuses a repository owned by someone else.
    UnsafeRepository,
    /// The user did not say yet that this repository can be trusted, so git was not started.
    UntrustedRepository,
    PermissionDenied,
    DiskFull,
    LockHeld,
    CorruptRepository,
    IdentityMissing,
    SigningFailed,
    HookFailed,

    // Arguments
    /// Rejected before running git.
    InvalidInput,
    RevisionNotFound,
    PathNotFound,
    AlreadyExists,
    /// The installed git, or this kind of repository or file, does not support the operation.
    Unsupported,

    // State of the repository
    NothingToCommit,
    DirtyWorktree,
    UnmergedFiles,
    Conflict,
    OperationInProgress,
    NoOperationInProgress,
    BranchCheckedOut,
    BranchNotMerged,
    UnrelatedHistories,
    /// Picking or reverting a merge needs to know which parent to compare it with.
    MainlineRequired,
    PatchFailed,
    /// The content changed since the UI displayed it: refresh and try again.
    StaleDiff,

    // Remotes
    AuthFailed,
    HostKeyVerification,
    RemoteNotFound,
    Network,
    NoUpstream,
    NonFastForward,
    /// Pull needs to know whether to merge or rebase.
    DivergentBranches,
    /// `--force-with-lease` found commits that were never fetched.
    LeaseRejected,
    /// Refused by the server: protected branch, server-side hook...
    RemoteRejected,

    // Technical
    Cancelled,
    Io,
    /// Unexpected git output: a bug in this crate.
    Parse,
    Unknown,
}

/// Any failure of this crate. Never contains credentials.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
#[error("{message}")]
pub struct GitError {
    pub kind: GitErrorKind,
    /// One or a few lines, in English. The UI shows its own text for `kind`, with this as detail.
    pub message: String,
    /// The command that failed, if one was run.
    pub command: Option<String>,
    pub exit_code: Option<i32>,
    pub stderr: String,
}

impl GitError {
    pub fn new(kind: GitErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            command: None,
            exit_code: None,
            stderr: String::new(),
        }
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new(GitErrorKind::InvalidInput, message)
    }

    /// Git printed something the parser of `what` does not understand.
    pub fn parse(what: &str, detail: impl std::fmt::Display) -> Self {
        Self::new(
            GitErrorKind::Parse,
            format!("unexpected output while reading {what}: {detail}"),
        )
    }

    pub fn is(&self, kind: GitErrorKind) -> bool {
        self.kind == kind
    }

    pub fn with_command(mut self, command: impl Into<String>) -> Self {
        self.command = Some(command.into());
        self
    }

    /// Builds the error for a finished command. `stdout` and `stderr` must already be redacted.
    pub fn from_exit(
        subcommand: &str,
        command: String,
        exit_code: Option<i32>,
        stdout: &str,
        stderr: &str,
    ) -> Self {
        Self {
            kind: classify(subcommand, exit_code, stdout, stderr),
            message: summarize(exit_code, stdout, stderr),
            command: Some(command),
            exit_code,
            stderr: stderr.trim_end().to_owned(),
        }
    }
}

impl From<std::io::Error> for GitError {
    fn from(error: std::io::Error) -> Self {
        use std::io::ErrorKind;
        let kind = match error.kind() {
            ErrorKind::PermissionDenied => GitErrorKind::PermissionDenied,
            ErrorKind::StorageFull => GitErrorKind::DiskFull,
            _ => GitErrorKind::Io,
        };
        Self::new(kind, error.to_string())
    }
}

/// Phrases of git (in English, which the runner enforces) and the kind they reveal.
///
/// The first matching rule wins, so specific phrases come before the generic ones that git prints
/// along with them. A rule matches when the output contains all its phrases.
///
/// Git rewords its messages: keep the old forms, down to the minimum version, next to the new ones.
/// `scripts/test-git-versions.sh` runs the tests with several versions. Do not decide what happened
/// from a kind if the repository, an exit code or a plumbing command can tell.
const RULES: &[(&[&str], GitErrorKind)] = {
    use GitErrorKind::*;
    &[
        (&["detected dubious ownership"], UnsafeRepository),
        (&["not a git repository"], NotARepository),
        (&["must be run in a work tree"], Unsupported),
        // Locks and storage
        (&["Unable to create", ".lock", "File exists"], LockHeld),
        (&["Another git process seems to be running"], LockHeld),
        (&["cannot lock ref", "File exists"], LockHeld),
        (&["No space left on device"], DiskFull),
        (&["Disk quota exceeded"], DiskFull),
        (&["cannot lock ref", "but expected"], StaleDiff),
        // Remotes, most specific first: "Could not read from remote repository" ends most of them
        (&["Host key verification failed"], HostKeyVerification),
        (
            &["REMOTE HOST IDENTIFICATION HAS CHANGED"],
            HostKeyVerification,
        ),
        (&["Authentication failed"], AuthFailed),
        (&["could not read Username"], AuthFailed),
        (&["could not read Password"], AuthFailed),
        (&["Permission denied (publickey"], AuthFailed),
        (&["Permission denied, please try again"], AuthFailed),
        (&["Too many authentication failures"], AuthFailed),
        (&["The requested URL returned error: 401"], AuthFailed),
        (&["The requested URL returned error: 403"], AuthFailed),
        (&["HTTP Basic: Access denied"], AuthFailed),
        (&["Could not resolve host"], Network),
        (&["Temporary failure in name resolution"], Network),
        (&["Name or service not known"], Network),
        (&["Connection refused"], Network),
        (&["Connection timed out"], Network),
        (&["Connection reset"], Network),
        (&["Network is unreachable"], Network),
        (&["No route to host"], Network),
        (&["Failed to connect to"], Network),
        (&["Operation timed out"], Network),
        (&["SSL certificate problem"], Network),
        (
            &["unexpected disconnect while reading sideband packet"],
            Network,
        ),
        (&["[rejected]", "(stale info)"], LeaseRejected),
        (
            &["[rejected]", "(remote ref updated since checkout)"],
            LeaseRejected,
        ),
        (&["[rejected]", "(already exists)"], AlreadyExists),
        (
            &["[rejected]", "(would clobber existing tag)"],
            AlreadyExists,
        ),
        (&["[rejected]", "(non-fast-forward)"], NonFastForward),
        (&["[rejected]", "(fetch first)"], NonFastForward),
        (&["[remote rejected]"], RemoteRejected),
        (&["Not possible to fast-forward"], NonFastForward),
        (
            &["Need to specify how to reconcile divergent branches"],
            DivergentBranches,
        ),
        (&["has no upstream branch"], NoUpstream),
        // The upstream branch was deleted on the remote.
        (
            &["Your configuration specifies to merge with the ref"],
            NoUpstream,
        ),
        (
            &["There is no tracking information for the current branch"],
            NoUpstream,
        ),
        (&["no upstream configured for branch"], NoUpstream),
        (&["does not appear to be a git repository"], RemoteNotFound),
        (&["Repository not found"], RemoteNotFound),
        (&["No such remote"], RemoteNotFound),
        (&["fatal: repository '", "' not found"], RemoteNotFound),
        (&["fatal: repository '", "' does not exist"], RemoteNotFound),
        (&["couldn't find remote ref"], RevisionNotFound),
        // Commit
        (&["Please tell me who you are"], IdentityMissing),
        (&["empty ident name"], IdentityMissing),
        (&["no email was given"], IdentityMissing),
        (&["gpg failed to sign the data"], SigningFailed),
        (&["failed to write commit object", "sign"], SigningFailed),
        (&["unable to sign the tag"], SigningFailed),
        (&["Couldn't load public key"], SigningFailed),
        (&["nothing to commit"], NothingToCommit),
        (&["no changes added to commit"], NothingToCommit),
        (&["nothing added to commit"], NothingToCommit),
        (&["would make\nit empty"], NothingToCommit),
        (&["You have nothing to amend"], NothingToCommit),
        (&["is now empty, possibly due to"], NothingToCommit),
        (&["due to empty commit message"], InvalidInput),
        (&["is a merge but no -m option"], MainlineRequired),
        // Operations in progress
        (&["You have not concluded your merge"], OperationInProgress),
        (&["You are in the middle of"], OperationInProgress),
        (
            &["cannot do a partial commit during a"],
            OperationInProgress,
        ),
        (
            &["You have not concluded your cherry-pick"],
            OperationInProgress,
        ),
        (&["there is already a rebase-"], OperationInProgress),
        (
            &["cherry-pick or revert is already in progress"],
            OperationInProgress,
        ),
        (&["cherry-pick is already in progress"], OperationInProgress),
        (&["revert is already in progress"], OperationInProgress),
        (
            &["previous rebase directory", "still exists"],
            OperationInProgress,
        ),
        (&["There is no merge to abort"], NoOperationInProgress),
        (&["There is no merge in progress"], NoOperationInProgress),
        (&["no rebase in progress"], NoOperationInProgress),
        (&["No rebase in progress"], NoOperationInProgress),
        (
            &["no cherry-pick or revert in progress"],
            NoOperationInProgress,
        ),
        (&["no cherry-pick in progress"], NoOperationInProgress),
        (&["no revert in progress"], NoOperationInProgress),
        (
            &["Resolve operation not in progress"],
            NoOperationInProgress,
        ),
        // Working tree
        (&["would be overwritten by"], DirtyWorktree),
        (&["would be removed by"], DirtyWorktree),
        (&["would lose untracked files"], DirtyWorktree),
        (&["not uptodate. Cannot merge"], DirtyWorktree),
        (&["You have unstaged changes"], DirtyWorktree),
        (&["You have uncommitted changes"], DirtyWorktree),
        (&["your index contains uncommitted changes"], DirtyWorktree),
        (&["Your index contains uncommitted changes"], DirtyWorktree),
        (&["contains modified or untracked files"], DirtyWorktree),
        (&["has local modifications"], DirtyWorktree),
        (&["has changes staged in the index"], DirtyWorktree),
        (&["has staged content different from both"], DirtyWorktree),
        (&["because you have unmerged files"], UnmergedFiles),
        (&["error: path '", "is unmerged"], UnmergedFiles),
        (
            &["you need to resolve your current index first"],
            UnmergedFiles,
        ),
        (
            &["is not possible because you have unmerged"],
            UnmergedFiles,
        ),
        (&["CONFLICT ("], Conflict),
        (&["Automatic merge failed"], Conflict),
        (&["Should not be doing an octopus"], Conflict),
        (&["after resolving the conflicts"], Conflict),
        (&["patch does not apply"], PatchFailed),
        (&["patch failed"], PatchFailed),
        (&["corrupt patch"], PatchFailed),
        (&["No valid patches in input"], PatchFailed),
        // Refs and paths
        (
            &["refusing to merge unrelated histories"],
            UnrelatedHistories,
        ),
        (&["is not fully merged"], BranchNotMerged),
        (&["is already checked out at"], BranchCheckedOut),
        (&["is already used by worktree"], BranchCheckedOut),
        (&["used by worktree at"], BranchCheckedOut),
        (&["checked out at"], BranchCheckedOut),
        (&["already exists"], AlreadyExists),
        (&["destination exists"], AlreadyExists),
        (&["not under version control"], PathNotFound),
        // Blame, tree and search
        (&["no such path"], PathNotFound),
        (&["not a tree object"], PathNotFound),
        (&["fatal: file ", " has only "], InvalidInput),
        (&["fatal: -e option, "], InvalidInput),
        (&["fatal: command line, '"], InvalidInput),
        (&["cannot use Perl-compatible regexes"], Unsupported),
        (&["did not match any file"], PathNotFound),
        (&["does not exist in"], PathNotFound),
        (&["is outside repository"], PathNotFound),
        (&["unknown revision or path"], RevisionNotFound),
        (&["bad revision"], RevisionNotFound),
        (&["Needed a single revision"], RevisionNotFound),
        (&["not a valid object name"], RevisionNotFound),
        (&["Not a valid object name"], RevisionNotFound),
        (&["not a valid ref"], RevisionNotFound),
        (&["as a valid ref"], RevisionNotFound),
        (&["invalid reference"], RevisionNotFound),
        (&["no branch named"], RevisionNotFound),
        (&["No branch named"], RevisionNotFound),
        (
            &["requested upstream branch", "does not exist"],
            RevisionNotFound,
        ),
        (&["not a commit"], RevisionNotFound),
        (&["not something we can merge"], RevisionNotFound),
        (&["does not have any commits yet"], RevisionNotFound),
        (&["ambiguous argument 'HEAD'"], RevisionNotFound),
        (&["branch '", "' not found"], RevisionNotFound),
        (&["tag '", "' not found"], RevisionNotFound),
        // Generic
        (&["is corrupt"], CorruptRepository),
        (&["loose object", "is empty"], CorruptRepository),
        (&["unable to read tree"], CorruptRepository),
        (&["index file corrupt"], CorruptRepository),
        (&["bad signature 0x"], CorruptRepository),
        (&["Permission denied"], PermissionDenied),
        (&["is not a git command"], Unsupported),
        (&["unknown option"], Unsupported),
        (&["Could not read from remote repository"], Network),
        (&["remote end hung up"], Network),
        (&["unable to access '"], Network),
    ]
};

fn classify(subcommand: &str, exit_code: Option<i32>, stdout: &str, stderr: &str) -> GitErrorKind {
    let contains = |phrase: &str| stderr.contains(phrase) || stdout.contains(phrase);

    // Git says nothing itself when a client-side hook refuses, and the output of the hook could
    // contain any of the phrases below. So rule out git's own reasons first.
    if exit_code == Some(1) {
        let own_reason = match subcommand {
            "commit" => {
                contains("nothing to commit")
                    || contains("no changes added to commit")
                    || contains("nothing added to commit")
                    || contains("would make\nit empty")
                    || contains("is now empty, possibly due to")
                    || contains("Aborting commit")
                    || contains("did not match any file")
            }
            "push" => {
                contains("[rejected]")
                    || contains("[remote rejected]")
                    || !contains("failed to push some refs")
            }
            _ => true,
        };
        if !own_reason {
            return GitErrorKind::HookFailed;
        }
    }

    RULES
        .iter()
        .find(|(phrases, _)| phrases.iter().all(|phrase| contains(phrase)))
        .map_or(GitErrorKind::Unknown, |(_, kind)| *kind)
}

/// Picks the lines worth showing: git's own errors, otherwise the end of the output.
fn summarize(exit_code: Option<i32>, stdout: &str, stderr: &str) -> String {
    const PREFIXES: [&str; 2] = ["fatal: ", "error: "];
    let own: Vec<&str> = stderr
        .lines()
        .filter_map(|line| PREFIXES.iter().find_map(|prefix| line.strip_prefix(prefix)))
        .take(3)
        .collect();
    if !own.is_empty() {
        return own.join("\n");
    }
    let last_line = |text: &str| {
        text.lines()
            .map(str::trim)
            .rfind(|line| !line.is_empty() && !line.starts_with("hint:"))
            .map(str::to_owned)
    };
    last_line(stderr)
        .or_else(|| last_line(stdout))
        .unwrap_or_else(|| match exit_code {
            Some(code) => format!("git exited with code {code}"),
            None => "git was terminated by a signal".to_owned(),
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kind(subcommand: &str, code: i32, stdout: &str, stderr: &str) -> GitErrorKind {
        classify(subcommand, Some(code), stdout, stderr)
    }

    #[test]
    fn specific_messages_win_over_generic_ones() {
        assert_eq!(
            kind(
                "fetch",
                128,
                "",
                "git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository."
            ),
            GitErrorKind::AuthFailed
        );
        assert_eq!(
            kind(
                "fetch",
                128,
                "",
                "ssh: Could not resolve hostname nope: Name or service not known\nfatal: Could not read from remote repository."
            ),
            GitErrorKind::Network
        );
        assert_eq!(
            kind(
                "push",
                1,
                "",
                " ! [rejected] main -> main (stale info)\nerror: failed to push some refs to 'x'"
            ),
            GitErrorKind::LeaseRejected
        );
        assert_eq!(
            kind(
                "push",
                1,
                "",
                " ! [remote rejected] main -> main (pre-receive hook declined)\nerror: failed to push some refs to 'x'"
            ),
            GitErrorKind::RemoteRejected
        );
    }

    #[test]
    fn hook_output_does_not_confuse_the_classification() {
        assert_eq!(
            kind("commit", 1, "", "error: 3 tests failed\nConnection refused"),
            GitErrorKind::HookFailed
        );
        assert_eq!(
            kind(
                "push",
                1,
                "",
                "lint failed\nerror: failed to push some refs to 'x'"
            ),
            GitErrorKind::HookFailed
        );
        assert_eq!(
            kind("commit", 1, "nothing to commit, working tree clean", ""),
            GitErrorKind::NothingToCommit
        );
    }

    #[test]
    fn message_keeps_what_git_says() {
        assert_eq!(
            summarize(Some(128), "", "hint: x\nfatal: bad revision 'nope'\n"),
            "bad revision 'nope'"
        );
        assert_eq!(summarize(Some(1), "CONFLICT\nfailed\n\n", ""), "failed");
        assert_eq!(summarize(Some(3), "", ""), "git exited with code 3");
    }
}
