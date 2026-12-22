//! Lanes of the commit graph.
//!
//! Each row describes only itself, so the UI can draw any visible slice of a long list. A lane is a
//! vertical line, numbered from the left, that waits for a commit to appear further down.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// A line crossing a row, or half of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GraphLine {
    pub lane: u32,
    /// Grows without limit: the UI takes it modulo the size of its palette.
    pub color: u32,
}

/// What to draw next to a commit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GraphRow {
    /// Where the commit is.
    pub lane: u32,
    pub color: u32,
    /// Lines from the top of the row to the commit. Empty for the tip of a branch.
    pub incoming: Vec<GraphLine>,
    /// Lines from the commit to the bottom of the row, one per parent, the first parent first.
    /// When a line of `passing` is on the same lane, it joins that one.
    pub outgoing: Vec<GraphLine>,
    /// Lines from top to bottom that do not touch the commit.
    pub passing: Vec<GraphLine>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
struct GraphLane {
    /// The commit this lane leads to.
    oid: String,
    color: u32,
}

/// The layout between two rows. Keep it to continue with the next page of commits.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GraphState {
    lanes: Vec<Option<GraphLane>>,
    next_color: u32,
}

impl GraphState {
    /// Lays out the next commit. Commits must come before their parents.
    pub fn push(&mut self, oid: &str, parents: &[String]) -> GraphRow {
        let mut incoming = Vec::new();
        let mut passing = Vec::new();
        for (index, slot) in self.lanes.iter_mut().enumerate() {
            let Some(lane) = slot else { continue };
            let line = line(index, lane.color);
            if lane.oid == oid {
                incoming.push(line);
                *slot = None;
            } else {
                passing.push(line);
            }
        }

        // The leftmost lane that led here goes on. The tip of a branch starts a new one.
        let (lane, color) = match incoming.first() {
            Some(line) => (line.lane as usize, line.color),
            None => (self.free_lane(), self.new_color()),
        };

        let mut outgoing = Vec::with_capacity(parents.len());
        for (rank, parent) in parents.iter().enumerate() {
            if parents[..rank].contains(parent) {
                continue;
            }
            // The first parent keeps the lane of the commit, so that a branch stays straight. The
            // others join the lane that already leads to them, if any.
            if rank == 0 {
                self.occupy(lane, parent, color);
                outgoing.push(line(lane, color));
            } else if let Some(existing) = self.lane_to(parent) {
                outgoing.push(existing);
            } else {
                let (lane, color) = (self.free_lane(), self.new_color());
                self.occupy(lane, parent, color);
                outgoing.push(line(lane, color));
            }
        }

        while self.lanes.last().is_some_and(Option::is_none) {
            self.lanes.pop();
        }
        GraphRow {
            lane: lane as u32,
            color,
            incoming,
            outgoing,
            passing,
        }
    }

    fn lane_to(&self, oid: &str) -> Option<GraphLine> {
        self.lanes.iter().enumerate().find_map(|(index, lane)| {
            let lane = lane.as_ref().filter(|lane| lane.oid == oid)?;
            Some(line(index, lane.color))
        })
    }

    fn free_lane(&self) -> usize {
        self.lanes
            .iter()
            .position(Option::is_none)
            .unwrap_or(self.lanes.len())
    }

    fn occupy(&mut self, index: usize, oid: &str, color: u32) {
        if index >= self.lanes.len() {
            self.lanes.resize(index + 1, None);
        }
        self.lanes[index] = Some(GraphLane {
            oid: oid.to_owned(),
            color,
        });
    }

    fn new_color(&mut self) -> u32 {
        let color = self.next_color;
        self.next_color = self.next_color.wrapping_add(1);
        color
    }
}

fn line(lane: usize, color: u32) -> GraphLine {
    GraphLine {
        lane: lane as u32,
        color,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layout(commits: &[(&str, &[&str])]) -> Vec<GraphRow> {
        let mut state = GraphState::default();
        commits
            .iter()
            .map(|(oid, parents)| {
                let parents: Vec<String> = parents.iter().map(|p| (*p).to_owned()).collect();
                state.push(oid, &parents)
            })
            .collect()
    }

    fn lanes(lines: &[GraphLine]) -> Vec<u32> {
        lines.iter().map(|line| line.lane).collect()
    }

    #[test]
    fn linear_history_stays_in_one_lane() {
        let rows = layout(&[("c", &["b"]), ("b", &["a"]), ("a", &[])]);
        assert!(
            rows.iter()
                .all(|row| row.lane == 0 && row.passing.is_empty())
        );
        assert!(rows[0].incoming.is_empty());
        assert!(rows[2].outgoing.is_empty());
    }

    #[test]
    fn merge_opens_a_lane_that_closes_at_the_fork() {
        // m merges x into b; both come from a.
        let rows = layout(&[("m", &["b", "x"]), ("x", &["a"]), ("b", &["a"]), ("a", &[])]);
        assert_eq!(lanes(&rows[0].outgoing), [0, 1]);
        assert_eq!((rows[1].lane, lanes(&rows[1].passing)), (1, vec![0]));
        assert_eq!((rows[2].lane, lanes(&rows[2].passing)), (0, vec![1]));
        assert_eq!((rows[3].lane, lanes(&rows[3].incoming)), (0, vec![0, 1]));
        assert_ne!(rows[0].color, rows[1].color);
    }

    #[test]
    fn a_free_lane_is_reused_and_a_merge_can_join_a_passing_line() {
        // Two tips; t2 merges b, which the lane of t1 already leads to.
        let rows = layout(&[
            ("t1", &["b"]),
            ("t2", &["c", "b"]),
            ("b", &["a"]),
            ("c", &[]),
            ("a", &[]),
            ("alone", &[]),
        ]);
        assert_eq!(lanes(&rows[1].outgoing), [1, 0]);
        assert_eq!(lanes(&rows[1].passing), [0]);
        assert_eq!(rows[5].lane, 0);
    }

    #[test]
    fn duplicate_parents_give_one_line() {
        assert_eq!(layout(&[("m", &["a", "a"])])[0].outgoing.len(), 1);
    }
}
