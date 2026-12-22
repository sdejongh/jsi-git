//! Finds which parts of the lines changed, inside a block of removed and added lines.

use similar::{Algorithm, DiffOp, capture_diff_slices};

use super::TextRange;

/// Blocks with more tokens than this are left without detail, to keep large diffs fast.
const MAX_TOKENS: usize = 4_000;

/// Below this share of common text, two lines are considered unrelated: marking the few words they
/// happen to share would only be noise.
const MIN_SIMILARITY: f64 = 0.35;

/// Changed ranges of each removed line, then of each added line. A line is given no range when it
/// changed entirely, or when no detail could be computed.
pub(super) fn changed_ranges(
    removed: &[&str],
    added: &[&str],
) -> (Vec<Vec<TextRange>>, Vec<Vec<TextRange>>) {
    let mut old = vec![Vec::new(); removed.len()];
    let mut new = vec![Vec::new(); added.len()];
    if removed.len() == added.len() {
        // Most often each line was edited in place.
        for index in 0..removed.len() {
            compare(
                &removed[index..=index],
                &added[index..=index],
                &mut old[index..],
                &mut new[index..],
            );
        }
    } else {
        compare(removed, added, &mut old, &mut new);
    }
    (old, new)
}

struct Token<'a> {
    text: &'a str,
    line: usize,
    /// In UTF-16 units, from the start of the line.
    start: u32,
}

fn compare(
    removed: &[&str],
    added: &[&str],
    old_ranges: &mut [Vec<TextRange>],
    new_ranges: &mut [Vec<TextRange>],
) {
    let old = tokenize(removed);
    let new = tokenize(added);
    if old.is_empty() || new.is_empty() || old.len() + new.len() > MAX_TOKENS {
        return;
    }
    let texts = |tokens: &[Token<'_>]| {
        tokens
            .iter()
            .map(|token| token.text.to_owned())
            .collect::<Vec<_>>()
    };
    let ops = capture_diff_slices(Algorithm::Myers, &texts(&old), &texts(&new));

    let weight = |tokens: &[Token<'_>]| -> usize {
        tokens.iter().map(|token| token.text.trim().len()).sum()
    };
    let common: usize = ops
        .iter()
        .map(|op| match *op {
            DiffOp::Equal { old_index, len, .. } => weight(&old[old_index..old_index + len]),
            _ => 0,
        })
        .sum();
    let total = weight(&old) + weight(&new);
    // Lines made only of spaces have no weight, and are worth comparing.
    if total > 0 && (2 * common) as f64 / (total as f64) < MIN_SIMILARITY {
        return;
    }

    for op in &ops {
        if !matches!(op, DiffOp::Equal { .. }) {
            mark(&old[op.old_range()], old_ranges);
            mark(&new[op.new_range()], new_ranges);
        }
    }
    drop_whole_lines(removed, old_ranges);
    drop_whole_lines(added, new_ranges);
}

/// Splits into words, runs of spaces, and single other characters.
fn tokenize<'a>(lines: &[&'a str]) -> Vec<Token<'a>> {
    #[derive(PartialEq, Clone, Copy)]
    enum Class {
        Word,
        Space,
        Other,
    }
    let class = |c: char| {
        if c.is_alphanumeric() || c == '_' {
            Class::Word
        } else if c.is_whitespace() {
            Class::Space
        } else {
            Class::Other
        }
    };
    let mut tokens = Vec::new();
    for (line, text) in lines.iter().enumerate() {
        let mut rest = *text;
        let mut start = 0;
        while let Some(first) = rest.chars().next() {
            let kind = class(first);
            let end = if kind == Class::Other {
                first.len_utf8()
            } else {
                rest.find(|c| class(c) != kind).unwrap_or(rest.len())
            };
            let (token, after) = rest.split_at(end);
            tokens.push(Token {
                text: token,
                line,
                start,
            });
            start += utf16_length(token);
            rest = after;
        }
    }
    tokens
}

/// Adds the tokens to the ranges of their lines, joining neighbours.
fn mark(tokens: &[Token<'_>], ranges: &mut [Vec<TextRange>]) {
    for token in tokens {
        let end = token.start + utf16_length(token.text);
        match ranges[token.line].last_mut() {
            Some(last) if last.end == token.start => last.end = end,
            _ => ranges[token.line].push(TextRange {
                start: token.start,
                end,
            }),
        }
    }
}

fn drop_whole_lines(lines: &[&str], ranges: &mut [Vec<TextRange>]) {
    for (line, ranges) in lines.iter().zip(ranges) {
        if matches!(ranges[..], [TextRange { start: 0, end }] if end == utf16_length(line)) {
            ranges.clear();
        }
    }
}

fn utf16_length(text: &str) -> u32 {
    u32::try_from(text.encode_utf16().count()).unwrap_or(u32::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The changed parts, cut out of the lines the way JavaScript would.
    fn changed<'a>(removed: &[&'a str], added: &[&'a str]) -> (Vec<Vec<String>>, Vec<Vec<String>>) {
        let (old, new) = changed_ranges(removed, added);
        let cut = |lines: &[&str], ranges: Vec<Vec<TextRange>>| {
            lines
                .iter()
                .zip(ranges)
                .map(|(line, ranges)| {
                    let units: Vec<u16> = line.encode_utf16().collect();
                    ranges
                        .iter()
                        .map(|range| {
                            String::from_utf16(&units[range.start as usize..range.end as usize])
                                .unwrap()
                        })
                        .collect()
                })
                .collect()
        };
        (cut(removed, old), cut(added, new))
    }

    #[test]
    fn one_word() {
        let (old, new) = changed(&["let 😀 = old_name(1);"], &["let 😀 = new_name(1);"]);
        assert_eq!(
            (old, new),
            (
                vec![vec!["old_name".to_owned()]],
                vec![vec!["new_name".to_owned()]]
            )
        );
    }

    #[test]
    fn only_spaces() {
        let (old, new) = changed(&["  a b"], &["    a b"]);
        assert_eq!(
            (old, new),
            (vec![vec!["  ".to_owned()]], vec![vec!["    ".to_owned()]])
        );
    }

    #[test]
    fn a_line_split_in_two() {
        let (old, new) = changed(&["call(first, second)"], &["call(first, second,", "third)"]);
        assert!(old[0].is_empty());
        assert_eq!(new, [[","], ["third"]]);
    }

    #[test]
    fn unrelated_lines_have_no_detail() {
        let (old, new) = changed(&["fn main() {"], &["// Something else entirely."]);
        assert!(old[0].is_empty() && new[0].is_empty());
    }
}
