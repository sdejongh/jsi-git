//! Conflict markers: finding them, and replacing them by a resolution.

/// A piece of a file with conflict markers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Region {
    Text(String),
    Conflict(Conflict),
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct Conflict {
    pub ours: String,
    /// Only with the `diff3` and `zdiff3` styles.
    pub base: Option<String>,
    pub theirs: String,
    pub ours_label: String,
    pub theirs_label: String,
    /// The lines as they were, markers included.
    pub raw: String,
}

/// Cuts a file at its conflict markers, made of `marker_size` characters. Markers that do not form
/// a complete conflict are ordinary text.
///
/// The separator can also be a line of the content, such as the underline of a title. `fits` tells
/// whether two texts can be ours and theirs, to choose between several.
pub(super) fn parse(
    text: &str,
    marker_size: usize,
    fits: impl Fn(&str, &str) -> bool,
) -> Vec<Region> {
    let lines: Vec<&str> = text.split_inclusive('\n').collect();
    let mut regions = Vec::new();
    let mut plain = String::new();
    let mut index = 0;
    while index < lines.len() {
        if let Some((conflict, count)) = parse_conflict(&lines[index..], marker_size, &fits) {
            if !plain.is_empty() {
                regions.push(Region::Text(std::mem::take(&mut plain)));
            }
            regions.push(Region::Conflict(conflict));
            index += count;
        } else {
            plain.push_str(lines[index]);
            index += 1;
        }
    }
    if !plain.is_empty() {
        regions.push(Region::Text(plain));
    }
    regions
}

/// Reads the conflict that starts at the first line, and tells how many lines it has.
fn parse_conflict(
    lines: &[&str],
    marker_size: usize,
    fits: impl Fn(&str, &str) -> bool,
) -> Option<(Conflict, usize)> {
    let marker = |line: &str, character: char| marker_label(line, character, marker_size);

    let ours_label = marker(lines.first()?, '<')?;
    let mut base_start = None;
    let mut separators = Vec::new();
    let mut end = None;
    for (index, line) in lines.iter().enumerate().skip(1) {
        if marker(line, '<').is_some() {
            return None; // Another start: the first one was not a marker.
        } else if marker(line, '|').is_some() && base_start.is_none() {
            base_start = Some(index);
            separators.clear(); // They were part of ours.
        } else if marker(line, '=').is_some_and(|label| label.is_empty()) {
            separators.push(index);
        } else if !separators.is_empty()
            && let Some(theirs_label) = marker(line, '>')
        {
            end = Some((index, theirs_label));
            break;
        }
    }
    let (end, theirs_label) = end?;
    let ours_end = |separator: usize| base_start.unwrap_or(separator);
    let ours = |separator: usize| lines[1..ours_end(separator)].concat();
    let theirs = |separator: usize| lines[separator + 1..end].concat();
    let first = *separators.first()?;
    let separator = if separators.len() == 1 {
        first
    } else {
        let mut candidates = separators.into_iter();
        candidates
            .find(|separator| fits(&ours(*separator), &theirs(*separator)))
            .unwrap_or(first)
    };
    Some((
        Conflict {
            ours: ours(separator),
            base: base_start.map(|start| lines[start + 1..separator].concat()),
            theirs: theirs(separator),
            ours_label,
            theirs_label,
            raw: lines[..=end].concat(),
        },
        end + 1,
    ))
}

/// What follows a marker, if the line is one.
fn marker_label(line: &str, character: char, size: usize) -> Option<String> {
    let line = line.trim_end_matches(['\n', '\r']);
    let rest = line.trim_start_matches(character);
    // All marker characters are ASCII.
    if line.len() - rest.len() != size {
        return None;
    }
    match rest.strip_prefix(' ') {
        Some(label) => Some(label.to_owned()),
        None => rest.is_empty().then(String::new),
    }
}

/// Puts `next` after `text`, on its own line.
pub(super) fn push_block(text: &mut String, next: &str) {
    if next.is_empty() {
        return;
    }
    if !text.is_empty() && !text.ends_with('\n') {
        // The end of the file on one side: use the line break of the other.
        let ending = if next.contains("\r\n") { "\r\n" } else { "\n" };
        text.push_str(ending);
    }
    text.push_str(next);
}

/// Gives the lines of an edited text the endings of the original ones. Text editors convert the
/// whole file to `\n`, so this does nothing if `text` still contains a `\r\n`.
///
/// A line that exists in `originals` keeps its ending, and the others take the most frequent one.
pub(super) fn restore_line_endings(text: &str, originals: &[&str]) -> String {
    if text.contains("\r\n") {
        return text.to_owned();
    }
    let mut endings = std::collections::HashMap::new();
    let (mut with_cr, mut without_cr) = (0_usize, 0_usize);
    for line in originals.iter().flat_map(|text| text.split_inclusive('\n')) {
        let Some(line) = line.strip_suffix('\n') else {
            continue;
        };
        let content = line.strip_suffix('\r');
        if content.is_some() {
            with_cr += 1;
        } else {
            without_cr += 1;
        }
        endings
            .entry(content.unwrap_or(line))
            .or_insert(content.is_some());
    }
    if with_cr == 0 {
        return text.to_owned();
    }
    let usual = with_cr > without_cr;
    text.split_inclusive('\n')
        .flat_map(|line| match line.strip_suffix('\n') {
            Some(content) => {
                let has_cr = if without_cr == 0 {
                    true
                } else {
                    endings.get(content).copied().unwrap_or(usual)
                };
                [content, if has_cr { "\r\n" } else { "\n" }]
            }
            None => [line, ""],
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(text: &str, marker_size: usize) -> Vec<Region> {
        super::parse(text, marker_size, |_, _| true)
    }

    fn conflicts(regions: &[Region]) -> Vec<&Conflict> {
        regions
            .iter()
            .filter_map(|region| match region {
                Region::Conflict(conflict) => Some(conflict),
                Region::Text(_) => None,
            })
            .collect()
    }

    fn rebuild(regions: &[Region]) -> String {
        regions
            .iter()
            .map(|region| match region {
                Region::Text(text) => text.as_str(),
                Region::Conflict(conflict) => conflict.raw.as_str(),
            })
            .collect()
    }

    #[test]
    fn all_styles() {
        let text = "a\n<<<<<<< HEAD\r\n1\r\n=======\r\n2\r\n>>>>>>> x y\r\nb\n\
                    <<<<<<< HEAD\n||||||| 123\nold\n=======\n3\n>>>>>>>\nend";
        let regions = parse(text, 7);
        assert_eq!(rebuild(&regions), text);
        assert_eq!(regions.len(), 5);
        let found = conflicts(&regions);
        assert_eq!(found[0].ours, "1\r\n");
        assert_eq!(found[0].theirs, "2\r\n");
        assert_eq!(found[0].theirs_label, "x y");
        assert_eq!(found[0].base, None);
        assert_eq!(found[1].ours, "");
        assert_eq!(found[1].base.as_deref(), Some("old\n"));
        assert_eq!(found[1].theirs, "3\n");
    }

    #[test]
    fn text_that_looks_like_markers() {
        for text in [
            "Title\n=======\n",
            "<<<<<<< a\nno end\n",
            "<<<<<<<< a\nx\n=======\ny\n>>>>>>> b\n",
            "<<<<<<<a\nx\n=======\ny\n>>>>>>> b\n",
            "",
        ] {
            assert!(conflicts(&parse(text, 7)).is_empty(), "{text}");
            assert_eq!(rebuild(&parse(text, 7)), text);
        }
        // Nested conflicts of a virtual base have longer markers.
        let nested = "<<<<<<< a\n1\n||||||| b\n<<<<<<<<< c\n2\n=========\n3\n>>>>>>>>> d\n\
                      =======\n4\n>>>>>>> e\n";
        let regions = parse(nested, 7);
        assert_eq!(
            conflicts(&regions)[0].base.as_deref(),
            Some("<<<<<<<<< c\n2\n=========\n3\n>>>>>>>>> d\n")
        );
        assert_eq!(conflicts(&parse("<<< a\n===\nx\n>>> b\n", 3)).len(), 1);
    }

    #[test]
    fn separators_in_the_content() {
        let text = "<<<<<<< a\nTitle\n=======\n=======\nOther\n=======\n>>>>>>> b\n";
        let regions = super::parse(text, 7, |ours, theirs| {
            "Title\n=======\n".contains(ours) && "Other\n=======\n".contains(theirs)
        });
        let found = conflicts(&regions)[0];
        assert_eq!(found.ours, "Title\n=======\n");
        assert_eq!(found.theirs, "Other\n=======\n");
        assert_eq!(rebuild(&regions), text);
    }

    #[test]
    fn line_endings() {
        let restore = restore_line_endings;
        assert_eq!(restore("a\nb", &["x\r\n"]), "a\r\nb");
        assert_eq!(restore("a\nb\n", &["a\nb\n"]), "a\nb\n");
        assert_eq!(restore("a\r\nb\n", &["x\r\n"]), "a\r\nb\n");
        assert_eq!(
            restore("a\nb\nnew\n", &["a\r\nb\nc\r\n"]),
            "a\r\nb\nnew\r\n"
        );
    }

    #[test]
    fn blocks_are_on_their_own_lines() {
        let mut text = "a".to_owned();
        push_block(&mut text, "");
        push_block(&mut text, "b\r\n");
        push_block(&mut text, "c\n");
        assert_eq!(text, "a\r\nb\r\nc\n");
    }
}
