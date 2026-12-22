//! Reading the progress git prints on its standard error.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// One update of a progress line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Progress {
    /// As git words it, such as `Receiving objects`. The UI translates the ones it knows.
    pub phase: String,
    /// Whether the server reports it.
    pub remote: bool,
    /// From 0 to 100. `None` when the total is unknown.
    pub percent: Option<u8>,
    pub current: Option<u64>,
    pub total: Option<u64>,
    /// Size and speed, such as `1.20 MiB | 500.00 KiB/s`.
    pub throughput: Option<String>,
    /// Whether this phase is finished.
    pub done: bool,
}

impl Progress {
    /// Parses one line, or returns `None` if it is an ordinary message.
    ///
    /// Recognised forms:
    /// - `Receiving objects:  42% (420/1000), 1.20 MiB | 500.00 KiB/s`
    /// - `remote: Enumerating objects: 5, done.`
    /// - `Rebasing (2/7)`
    pub fn parse(line: &str) -> Option<Self> {
        let line = line.trim_end();
        let (remote, line) = match line.strip_prefix("remote: ") {
            Some(rest) => (true, rest.trim_end()),
            None => (false, line),
        };

        if let Some(counts) = line
            .strip_prefix("Rebasing (")
            .and_then(|rest| rest.strip_suffix(')'))
        {
            let (current, total) = parse_counts(counts)?;
            return Some(Self {
                phase: "Rebasing".to_owned(),
                remote,
                percent: percent(current, total),
                current: Some(current),
                total: Some(total),
                throughput: None,
                done: false,
            });
        }

        let (phase, rest) = line.split_once(": ")?;
        if phase.is_empty() || !phase.starts_with(|c: char| c.is_ascii_uppercase()) {
            return None;
        }
        let (rest, done) = match rest.trim_start().strip_suffix(", done.") {
            Some(rest) => (rest, true),
            None => (rest.trim_start(), false),
        };
        let (counter, throughput) = match rest.split_once(", ") {
            Some((counter, throughput)) => (counter, Some(throughput.to_owned())),
            None => (rest, None),
        };
        // `remote: Total 5 (delta 0), reused 0` and other sentences fail here.
        let (percent, current, total) = match counter.split_once("% (") {
            Some((percent, counts)) => {
                let (current, total) = parse_counts(counts.strip_suffix(')')?)?;
                (
                    percent.parse().ok().map(|p: u8| p.min(100)),
                    current,
                    Some(total),
                )
            }
            None => (None, counter.parse().ok()?, None),
        };
        Some(Self {
            phase: phase.to_owned(),
            remote,
            percent,
            current: Some(current),
            total,
            throughput,
            done,
        })
    }
}

fn parse_counts(counts: &str) -> Option<(u64, u64)> {
    let (current, total) = counts.split_once('/')?;
    Some((current.parse().ok()?, total.parse().ok()?))
}

fn percent(current: u64, total: u64) -> Option<u8> {
    u8::try_from(current.saturating_mul(100).checked_div(total)?).ok()
}

/// Splits a stream into lines ended by `\n` or, for progress updates, by `\r`.
#[derive(Default)]
pub(super) struct LineSplitter {
    pending: Vec<u8>,
    after_cr: bool,
}

impl LineSplitter {
    /// Calls `line` with each complete line, without its end.
    pub fn push(&mut self, chunk: &[u8], mut line: impl FnMut(&[u8])) {
        for piece in chunk.split_inclusive(|byte| matches!(byte, b'\n' | b'\r')) {
            // The end of a `\r\n` pair, possibly cut between two chunks.
            if std::mem::take(&mut self.after_cr) && piece == b"\n" {
                continue;
            }
            match piece {
                [body @ .., end @ (b'\n' | b'\r')] => {
                    self.pending.extend_from_slice(body);
                    line(&self.pending);
                    self.pending.clear();
                    self.after_cr = *end == b'\r';
                }
                body => self.pending.extend_from_slice(body),
            }
        }
    }

    pub fn finish(self, mut line: impl FnMut(&[u8])) {
        if !self.pending.is_empty() {
            line(&self.pending);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_lines() {
        let receiving =
            Progress::parse("Receiving objects:  42% (420/1000), 1.20 MiB | 500.00 KiB/s").unwrap();
        assert_eq!(receiving.phase, "Receiving objects");
        assert_eq!(receiving.percent, Some(42));
        assert_eq!(
            (receiving.current, receiving.total),
            (Some(420), Some(1000))
        );
        assert_eq!(
            receiving.throughput.as_deref(),
            Some("1.20 MiB | 500.00 KiB/s")
        );
        assert!(!receiving.done);

        let done = Progress::parse("Resolving deltas: 100% (3/3), done.").unwrap();
        assert!(done.done);
        assert_eq!(done.throughput, None);

        let remote = Progress::parse("remote: Enumerating objects: 5, done.        ").unwrap();
        assert!(remote.remote && remote.done);
        assert_eq!((remote.percent, remote.current), (None, Some(5)));

        let rebase = Progress::parse("Rebasing (2/8)").unwrap();
        assert_eq!(rebase.percent, Some(25));
    }

    #[test]
    fn ordinary_messages_are_not_progress() {
        for line in [
            "fatal: bad revision 'x'",
            "error: 5",
            "Cloning into 'x'...",
            "remote: Total 5 (delta 0), reused 0 (delta 0), pack-reused 0",
            "From https://example.com/x",
            "Warning: something",
            "",
        ] {
            assert_eq!(Progress::parse(line), None, "{line}");
        }
    }

    #[test]
    fn lines_end_with_either_character() {
        let mut splitter = LineSplitter::default();
        let mut lines = Vec::new();
        for chunk in [&b"a 1%\ra 2"[..], b"%\r", b"done\r", b"\n\nend"] {
            splitter.push(chunk, |line| {
                lines.push(String::from_utf8_lossy(line).into_owned())
            });
        }
        splitter.finish(|line| lines.push(String::from_utf8_lossy(line).into_owned()));
        assert_eq!(lines, ["a 1%", "a 2%", "done", "", "end"]);
    }
}
