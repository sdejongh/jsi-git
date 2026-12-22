//! Searching the content of files, with `git grep`.

use std::ops::ControlFlow;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, Result},
    path::{RepoPath, os_string_from_bytes},
    repo,
    runner::{Git, StreamEvent},
    text,
    validate::{Revision, checked_string, no_nul},
};

checked_string!(
    /// A pattern limiting a search to some files, with the globs and magic of git, such as
    /// `*.rs` or `:(exclude)vendor`.
    Pathspec,
    "path pattern",
    |spec| {
        match spec.is_empty() || spec.contains('\0') {
            true => Err("it is empty or contains a NUL character"),
            false => Ok(()),
        }
    }
);

/// Where to search.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(export)]
pub enum SearchScope {
    /// The tracked files of the worktree.
    #[default]
    Worktree,
    /// Also the files that are not tracked, ignored ones only with `ignored`.
    Untracked {
        #[serde(default)]
        #[ts(as = "Option<_>", optional)]
        ignored: bool,
    },
    /// What is staged.
    Index,
    Revision {
        revision: Revision,
    },
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum PatternSyntax {
    #[default]
    Fixed,
    /// Extended regular expression.
    Regex,
    /// Perl compatible, if git was built with it.
    Perl,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct SearchQuery {
    pub pattern: String,
    #[ts(as = "Option<_>", optional)]
    pub scope: SearchScope,
    #[ts(as = "Option<_>", optional)]
    pub syntax: PatternSyntax,
    #[ts(as = "Option<_>", optional)]
    pub ignore_case: bool,
    #[ts(as = "Option<_>", optional)]
    pub whole_words: bool,
    /// Lines shown around each match.
    #[ts(as = "Option<_>", optional)]
    pub context: u32,
    #[ts(as = "Option<_>", optional)]
    pub pathspecs: Vec<Pathspec>,
    /// Also inside checked out submodules.
    #[ts(as = "Option<_>", optional)]
    pub submodules: bool,
    /// Stops after this many matching lines. 2000 by default.
    pub max_results: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SearchLine {
    pub number: u32,
    /// Byte position of the first match, from 1. `None` for a line of context.
    pub column: Option<u32>,
    /// Truncated after 2000 characters.
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SearchFile {
    pub path: RepoPath,
    pub lines: Vec<SearchLine>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SearchResults {
    pub files: Vec<SearchFile>,
    pub matches: u32,
    /// The search stopped at the limit.
    pub truncated: bool,
}

const DEFAULT_MAX_RESULTS: u32 = 2000;
const MAX_LINE_CHARS: usize = 2000;

/// Finds lines matching a pattern. Binary files are skipped. Cancel through the handle.
pub async fn search(git: &Git, query: &SearchQuery) -> Result<SearchResults> {
    let pattern = no_nul("the pattern", &query.pattern)?;
    if pattern.is_empty() || pattern.contains('\n') {
        return Err(GitError::invalid(
            "the pattern is empty or has several lines",
        ));
    }
    let limit = query.max_results.unwrap_or(DEFAULT_MAX_RESULTS);
    let mut cmd = git
        .read("grep")
        .args([
            "-z",
            "-I",
            "--line-number",
            "--column",
            "--full-name",
            "--no-textconv",
        ])
        .arg(match query.syntax {
            PatternSyntax::Fixed => "--fixed-strings",
            PatternSyntax::Regex => "--extended-regexp",
            PatternSyntax::Perl => "--perl-regexp",
        })
        .arg_if(query.ignore_case, "--ignore-case")
        .arg_if(query.whole_words, "--word-regexp")
        .arg_if(query.context > 0, format!("--context={}", query.context))
        .arg(if query.submodules {
            "--recurse-submodules"
        } else {
            "--no-recurse-submodules"
        })
        .arg("-e")
        .arg(pattern);
    // Git prefixes the paths of a revision with its name.
    let mut prefix = 0;
    match &query.scope {
        SearchScope::Worktree => {}
        SearchScope::Untracked { ignored } => {
            cmd = cmd.arg("--untracked").arg(if *ignored {
                "--no-exclude-standard"
            } else {
                "--exclude-standard"
            });
        }
        SearchScope::Index => cmd = cmd.arg("--cached"),
        SearchScope::Revision { revision } => {
            let commit = repo::resolve(git, revision).await?;
            prefix = commit.len() + 1;
            cmd = cmd.rev(commit);
        }
    }
    let specs = query
        .pathspecs
        .iter()
        .map(|spec| os_string_from_bytes(text::unescape(spec.as_str())?))
        .collect::<Result<Vec<_>>>()?;

    let mut parser = Parser {
        results: SearchResults::default(),
        limit,
        prefix,
        with_context: query.context > 0,
        fields: Vec::new(),
        path: Vec::new(),
    };
    // 1: nothing found.
    cmd.pathspecs(specs)
        .ok_codes(&[0, 1])
        .stream(0, |event| match event {
            StreamEvent::Stdout(record) => parser.push(record),
            StreamEvent::Stderr(_) => ControlFlow::Continue(()),
        })
        .await?;
    Ok(parser.results)
}

/// Git writes `path NUL line NUL [column NUL] text LF`, so splitting at NUL leaves a text and the
/// next path in the same record. A line of context has no column: its third record has the line
/// break.
struct Parser {
    results: SearchResults,
    limit: u32,
    prefix: usize,
    with_context: bool,
    /// The fields of the line being read: number, then column.
    fields: Vec<u32>,
    path: Vec<u8>,
}

impl Parser {
    fn push(&mut self, record: &[u8]) -> ControlFlow<()> {
        let number = || std::str::from_utf8(record).ok()?.parse::<u32>().ok();
        match self.fields.len() {
            0 if self.path.is_empty() => self.path = record.to_vec(),
            0 => self.fields.extend(number()),
            count => match record.iter().position(|byte| *byte == b'\n') {
                None if count == 1 => self.fields.extend(number()),
                end => {
                    let end = end.unwrap_or(record.len());
                    let flow = self.add(&record[..end]);
                    let mut next = record.get(end + 1..).unwrap_or_default();
                    // Groups of lines are separated when there is context.
                    while self.with_context && next.starts_with(b"--\n") {
                        next = &next[3..];
                    }
                    self.path = next.to_vec();
                    self.fields.clear();
                    return flow;
                }
            },
        }
        ControlFlow::Continue(())
    }

    fn add(&mut self, line: &[u8]) -> ControlFlow<()> {
        let column = self.fields.get(1).copied();
        if column.is_some() {
            if self.results.matches >= self.limit {
                self.results.truncated = true;
                return ControlFlow::Break(());
            }
            self.results.matches += 1;
        }
        let path = RepoPath::from_git(self.path.get(self.prefix..).unwrap_or_default());
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        let mut text = text::lossy(line);
        if let Some((end, _)) = text.char_indices().nth(MAX_LINE_CHARS) {
            text.truncate(end);
        }
        let line = SearchLine {
            number: self.fields.first().copied().unwrap_or(0),
            column,
            text,
        };
        match self.results.files.last_mut() {
            Some(file) if file.path == path => file.lines.push(line),
            _ => self.results.files.push(SearchFile {
                path,
                lines: vec![line],
            }),
        }
        ControlFlow::Continue(())
    }
}
