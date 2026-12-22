//! Finding the commit that introduced a change, by halving the history.

use std::{fs, ops::ControlFlow};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, GitErrorKind, Result},
    parse::split_once,
    path::RepoPath,
    repo,
    runner::{Git, StreamEvent},
    text,
    validate::{Revision, checked_string, no_nul},
};

checked_string!(
    /// A word replacing `bad` or `good`, such as `slow` and `fast`.
    BisectTerm,
    "bisect term",
    |term| {
        const RESERVED: [&str; 11] = [
            "help",
            "start",
            "skip",
            "next",
            "reset",
            "visualize",
            "view",
            "replay",
            "log",
            "run",
            "terms",
        ];
        if RESERVED.contains(&term) {
            return Err("it is a command of bisect");
        }
        let fits = |c: char| c.is_alphanumeric() || c == '-' || c == '_';
        if term.is_empty() || term.starts_with('-') || !term.chars().all(fits) {
            return Err("only letters, digits, '-' and '_' are allowed");
        }
        Ok(())
    }
);

/// The words marking commits: `bad`/`good` unless chosen otherwise.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BisectTerms {
    /// Marks a commit that has the change.
    pub bad: String,
    pub good: String,
}

impl Default for BisectTerms {
    fn default() -> Self {
        Self {
            bad: "bad".to_owned(),
            good: "good".to_owned(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(export)]
pub enum BisectOutcome {
    /// The first bad commit.
    Found { commit: String },
    /// The commits left could not be tested: any of these can be the first bad one.
    Inconclusive { candidates: Vec<String> },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BisectState {
    pub terms: BisectTerms,
    /// The branch or commit to return to.
    pub start: Option<String>,
    /// The commit to test now.
    pub current: Option<String>,
    /// `None` until one is given.
    pub bad: Option<String>,
    pub good: Vec<String>,
    pub skipped: Vec<String>,
    /// The bisection only looks at commits changing these.
    pub paths: Vec<RepoPath>,
    /// Commits that can still be the first bad one. `None` until both ends are known.
    pub remaining: Option<u32>,
    /// Estimate of the tests left.
    pub steps: Option<u32>,
    pub outcome: Option<BisectOutcome>,
    pub first_parent: bool,
    /// HEAD does not move: the commit to test is `BISECT_HEAD`.
    pub no_checkout: bool,
}

const LITERAL: &str = ":(literal)";

/// The bisection in progress, if any.
pub async fn state(git: &Git) -> Result<Option<BisectState>> {
    let git_dir = repo::git_dir(git).await?;
    if !git_dir.join("BISECT_START").exists() {
        return Ok(None);
    }
    let read = |name: &str| fs::read(git_dir.join(name)).ok();
    let start = read("BISECT_START")
        .map(|content| text::lossy(&content).trim_end().to_owned())
        .filter(|start| !start.is_empty());
    let terms = read("BISECT_TERMS")
        .and_then(|content| {
            let content = text::lossy(&content);
            let mut lines = content.lines();
            Some(BisectTerms {
                bad: lines.next()?.to_owned(),
                good: lines.next()?.to_owned(),
            })
        })
        .unwrap_or_default();
    let paths = read("BISECT_NAMES")
        .map(|content| unquote_words(&content))
        .unwrap_or_default()
        .into_iter()
        .filter(|word| word != b"--")
        .map(|word| {
            let word = word.strip_prefix(LITERAL.as_bytes()).unwrap_or(&word);
            RepoPath::from_git(word)
        })
        .collect::<Vec<_>>();
    let no_checkout = git_dir.join("BISECT_HEAD").exists();

    let refs = git
        .read("for-each-ref")
        .args(["--format=%(objectname) %(refname)", "refs/bisect"])
        .run()
        .await?;
    let (mut bad, mut good, mut skipped) = (None, Vec::new(), Vec::new());
    for line in text::lossy(&refs.stdout).lines() {
        let Some((oid, name)) = line.split_once(' ') else {
            continue;
        };
        let name = name.strip_prefix("refs/bisect/").unwrap_or(name);
        if name == terms.bad {
            bad = Some(oid.to_owned());
        } else if name.starts_with(&format!("{}-", terms.good)) {
            good.push(oid.to_owned());
        } else if name.starts_with("skip-") {
            skipped.push(oid.to_owned());
        }
    }

    let current = if no_checkout {
        read("BISECT_HEAD").map(|content| text::lossy(&content).trim_end().to_owned())
    } else {
        repo::try_resolve(git, &Revision::head()).await?
    };
    let first_parent = git_dir.join("BISECT_FIRST_PARENT").exists();
    let mut state = BisectState {
        outcome: outcome(
            &text::lossy(&read("BISECT_LOG").unwrap_or_default()),
            &terms,
        ),
        terms,
        start,
        current,
        bad,
        good,
        skipped,
        paths,
        remaining: None,
        steps: None,
        first_parent,
        no_checkout,
    };
    if state.bad.is_some() && !state.good.is_empty() {
        match &state.outcome {
            Some(BisectOutcome::Found { .. }) => {
                state.remaining = Some(1);
                state.steps = Some(0);
            }
            _ => {
                let remaining = count(candidates_of(git, &state).await?.len());
                state.remaining = Some(remaining);
                // As git estimates it.
                state.steps = Some(remaining.checked_ilog2().unwrap_or(0));
            }
        }
    }
    Ok(Some(state))
}

fn count(value: usize) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

/// Git concludes in its log, the only trace of it.
fn outcome(log: &str, terms: &BisectTerms) -> Option<BisectOutcome> {
    let oid = |line: &str| {
        let (_, rest) = line.split_once('[')?;
        Some(rest.split_once(']')?.0.to_owned())
    };
    // The term is between quotes since git 2.56.
    let is = |line: &str, start: &str| {
        let line = line.strip_prefix(start);
        let line = line.and_then(|line| line.strip_prefix(" first "));
        line.is_some_and(|line| {
            let term = line.split_once(" commit: [").map(|(term, _)| term);
            term.is_some_and(|term| term == terms.bad || term == format!("'{}'", terms.bad))
        })
    };
    let last = log.lines().last()?;
    if is(last, "#") {
        return Some(BisectOutcome::Found { commit: oid(last)? });
    }
    let candidates: Vec<String> = log
        .lines()
        .rev()
        .take_while(|line| is(line, "# possible"))
        .filter_map(oid)
        .collect();
    (!candidates.is_empty()).then_some(BisectOutcome::Inconclusive { candidates })
}

async fn candidates_of(git: &Git, state: &BisectState) -> Result<Vec<String>> {
    let Some(bad) = &state.bad else {
        return Ok(Vec::new());
    };
    let mut cmd = git
        .read("rev-list")
        .arg_if(state.first_parent, "--first-parent")
        .rev(bad)
        .revs(state.good.iter().map(|good| format!("^{good}")));
    cmd = if state.paths.is_empty() {
        cmd.paths([])
    } else {
        cmd.paths(&state.paths)
    };
    Ok(cmd.run().await?.text().lines().map(str::to_owned).collect())
}

/// The commits still suspected, newest first, to show them in the graph. Includes the skipped ones.
/// Empty until a bad and a good commit are known.
pub async fn candidates(git: &Git) -> Result<Vec<String>> {
    match state(git).await? {
        Some(state) if !state.good.is_empty() => match state.outcome {
            Some(BisectOutcome::Found { commit }) => Ok(vec![commit]),
            _ => candidates_of(git, &state).await,
        },
        _ => Ok(Vec::new()),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct BisectStartOptions {
    pub bad: Option<Revision>,
    #[ts(as = "Option<_>", optional)]
    pub good: Vec<Revision>,
    /// Both or neither.
    pub bad_term: Option<BisectTerm>,
    pub good_term: Option<BisectTerm>,
    #[ts(as = "Option<_>", optional)]
    pub paths: Vec<RepoPath>,
    #[ts(as = "Option<_>", optional)]
    pub first_parent: bool,
    /// Leaves the worktree alone. The only way in a bare repository.
    #[ts(as = "Option<_>", optional)]
    pub no_checkout: bool,
}

/// Starts a bisection. Once a bad and a good commit are known, git checks out the one to test, and
/// runs the `post-checkout` hook.
pub async fn start(git: &Git, options: &BisectStartOptions) -> Result<BisectState> {
    if state(git).await?.is_some() {
        return Err(GitError::new(
            GitErrorKind::OperationInProgress,
            "a bisection is already in progress",
        ));
    }
    let terms = match (&options.bad_term, &options.good_term) {
        (None, None) => None,
        (Some(bad), Some(good)) if bad != good => Some((bad, good)),
        _ => return Err(GitError::invalid("two different terms are needed")),
    };
    let mut bad = None;
    if let Some(revision) = &options.bad {
        bad = Some(repo::resolve(git, revision).await?);
    }
    let mut good = Vec::new();
    for revision in &options.good {
        good.push(repo::resolve(git, revision).await?);
    }
    let mut cmd = git.write("bisect").arg("start");
    if let Some((bad, good)) = terms {
        cmd = cmd
            .arg(format!("--term-new={bad}"))
            .arg(format!("--term-old={good}"));
    }
    cmd = cmd
        .arg_if(options.first_parent, "--first-parent")
        .arg_if(options.no_checkout, "--no-checkout");
    // Positionally, the first revision is the bad one.
    if let Some(bad) = &bad {
        cmd = cmd.rev(bad).revs(&good);
    }
    // Git remembers the paths, but not `--literal-pathspecs`: the magic goes in each of them.
    let pathspecs = options
        .paths
        .iter()
        .map(|path| {
            let mut spec = std::ffi::OsString::from(LITERAL);
            spec.push(path.to_os_string()?);
            Ok(spec)
        })
        .collect::<Result<Vec<_>>>()?;
    // 2: there is nothing but skipped commits to test.
    cmd.pathspecs(pathspecs).ok_codes(&[0, 2]).run().await?;
    if bad.is_none() && !good.is_empty() {
        mark(git, BisectVerdict::Good, &options.good).await?;
    }
    current(git).await
}

async fn current(git: &Git) -> Result<BisectState> {
    state(git).await?.ok_or_else(|| {
        GitError::new(
            GitErrorKind::NoOperationInProgress,
            "no bisection is in progress",
        )
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum BisectVerdict {
    Good,
    Bad,
    /// Cannot be tested.
    Skip,
}

/// Gives the verdict on some commits, or on the one being tested if `revisions` is empty. Only one
/// commit can be bad. Git then checks out the next commit to test.
pub async fn mark(
    git: &Git,
    verdict: BisectVerdict,
    revisions: &[Revision],
) -> Result<BisectState> {
    let terms = current(git).await?.terms;
    let word = match verdict {
        BisectVerdict::Good => &terms.good,
        BisectVerdict::Bad => &terms.bad,
        BisectVerdict::Skip => "skip",
    };
    let mut oids = Vec::new();
    for revision in revisions {
        oids.push(repo::resolve(git, revision).await?);
    }
    // The word comes from a file of the git directory, which only git writes.
    git.write("bisect")
        .arg(word)
        .revs(oids)
        .ok_codes(&[0, 2])
        .run()
        .await?;
    current(git).await
}

/// Ends the bisection and returns to where it started, or to `revision`. Does nothing if there is
/// none.
pub async fn reset(git: &Git, revision: Option<&Revision>) -> Result<()> {
    let mut cmd = git.write("bisect").arg("reset");
    if let Some(revision) = revision {
        cmd = cmd.rev(repo::resolve(git, revision).await?);
    }
    cmd.run().await?;
    Ok(())
}

/// The verdicts so far, in the format [`replay`] reads.
pub async fn log(git: &Git) -> Result<String> {
    current(git).await?;
    Ok(text::lossy(
        &git.read("bisect").arg("log").run().await?.stdout,
    ))
}

/// Starts again from a saved log, replacing the bisection in progress. Git reads only the bisect
/// commands of the log: nothing in it is executed.
pub async fn replay(git: &Git, log: &str) -> Result<BisectState> {
    let log = no_nul("the log", log)?;
    let file = repo::git_dir(git).await?.join("JSI_BISECT_REPLAY");
    fs::write(&file, log)?;
    let result = git
        .write("bisect")
        .arg("replay")
        .arg(&file)
        .ok_codes(&[0, 2])
        .run()
        .await;
    fs::remove_file(&file)?;
    result?;
    current(git).await
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BisectRunResult {
    /// What git and the command printed, truncated after 1 MiB.
    pub output: String,
    pub state: BisectState,
}

/// Tests each commit with a command until the answer is found: exit code 0 means good, 125 skip,
/// 1 to 127 bad, and anything else stops. A bad and a good commit must be known.
///
/// **Runs a user command**: `command` goes to `sh -c` (the shell of Git for Windows on Windows), in
/// the worktree, with the rights of the application. It must be what the user typed, never anything
/// read from the repository. The files it uses (scripts, makefiles) are those of each tested
/// commit: the user must be told that a bisection runs the code of old commits. It inherits the
/// environment of the runner (`LC_ALL=C.UTF-8`, no editor, no colour).
///
/// Cancelling kills the command; the bisection stays where it was.
pub async fn run(
    git: &Git,
    command: &str,
    mut on_line: impl FnMut(&str) + Send,
) -> Result<BisectRunResult> {
    let command = no_nul("the command", command)?;
    if command.trim().is_empty() {
        return Err(GitError::invalid("the command is empty"));
    }
    let state = current(git).await?;
    if state.bad.is_none() || state.good.is_empty() {
        return Err(GitError::invalid(
            "a good and a bad commit are needed before running a command",
        ));
    }
    let mut output = String::new();
    git.write("bisect")
        .args(["run", "sh", "-c", command])
        .ok_codes(&[0, 2])
        .stream(b'\n', |event| {
            let (StreamEvent::Stdout(line) | StreamEvent::Stderr(line)) = event;
            let line = text::lossy(line);
            on_line(&line);
            if output.len() < 1024 * 1024 {
                output.push_str(&line);
                output.push('\n');
            }
            ControlFlow::Continue(())
        })
        .await?;
    Ok(BisectRunResult {
        output,
        state: current(git).await?,
    })
}

/// Splits words quoted like a POSIX shell, as git writes `BISECT_NAMES`: `'a' 'it'\''s'`.
fn unquote_words(line: &[u8]) -> Vec<Vec<u8>> {
    let mut words = Vec::new();
    let mut word: Option<Vec<u8>> = None;
    let mut rest = line;
    while let Some((&byte, after)) = rest.split_first() {
        rest = after;
        match byte {
            b'\'' => {
                let (quoted, after) = split_once(rest, b'\'').unwrap_or((rest, b""));
                word.get_or_insert_default().extend_from_slice(quoted);
                rest = after;
            }
            b'\\' => {
                if let Some((&next, after)) = rest.split_first() {
                    word.get_or_insert_default().push(next);
                    rest = after;
                }
            }
            b' ' | b'\n' => words.extend(word.take()),
            _ => word.get_or_insert_default().push(byte),
        }
    }
    words.extend(word);
    words
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quoted_paths() {
        let words = unquote_words(b" 'a b' 'it'\\''s' 'x\ny'\n");
        assert_eq!(words, [&b"a b"[..], b"it's", b"x\ny"]);
        assert!(unquote_words(b"\n").is_empty());
    }
}
