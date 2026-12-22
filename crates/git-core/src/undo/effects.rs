//! What an operation changed: the difference between the states before and after it.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::capture::{
    Captured, Content, HeadState, IndexEntries, IndexEntry, OperationState, Stash, State, Variable,
};
use crate::path::RepoPath;

/// The value before the operation, then after it.
pub type Change<T> = (T, T);

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Effects {
    pub head: Option<Change<HeadState>>,
    pub refs: BTreeMap<String, Change<Option<String>>>,
    pub branch_config: BTreeMap<String, Change<Vec<Variable>>>,
    pub stashes: Option<Change<Vec<Stash>>>,
    pub operation: Option<Change<OperationState>>,
    pub index: BTreeMap<RepoPath, Change<Vec<IndexEntry>>>,
    /// Whether there was no index file at all before, unlike an empty one.
    pub index_created: bool,
    pub index_fingerprint: String,
    pub files: BTreeMap<RepoPath, Change<Content>>,
}

impl Effects {
    pub fn between(before: &State, before_index: &IndexEntries, after: &Captured) -> Self {
        let state = &after.state;
        let index = changes(before_index, &after.index);

        let mut paths: BTreeSet<&RepoPath> =
            before.files.keys().chain(state.files.keys()).collect();
        paths.extend(index.keys());
        let files = paths
            .into_iter()
            .filter_map(|path| {
                let change = (
                    before.content(path, before_index),
                    state.content(path, &after.index),
                );
                // An ignored file was not recorded, so it can be neither compared nor restored.
                (change.0 != change.1 && change.0 != Content::Ignored)
                    .then(|| (path.clone(), change))
            })
            .collect();

        Self {
            head: changed(&before.head, &state.head),
            refs: options(&before.refs, &state.refs),
            branch_config: changes(&before.branch_config, &state.branch_config),
            stashes: match (&before.stashes, &state.stashes) {
                (Some(before), Some(after)) => changed(before, after),
                _ => None,
            },
            operation: changed(&before.operation, &state.operation),
            index,
            index_created: before.scope.worktree
                && before.index.is_none()
                && !after.index_fingerprint.is_empty(),
            index_fingerprint: after.index_fingerprint.clone(),
            files,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.head.is_none()
            && self.refs.is_empty()
            && self.branch_config.is_empty()
            && self.stashes.is_none()
            && self.operation.is_none()
            && self.index.is_empty()
            && self.files.is_empty()
    }

    pub fn changed_files(&self) -> usize {
        let paths: BTreeSet<_> = self.index.keys().chain(self.files.keys()).collect();
        paths.len()
    }
}

fn changed<T: Clone + PartialEq>(before: &T, after: &T) -> Option<Change<T>> {
    (before != after).then(|| (before.clone(), after.clone()))
}

fn options<K: Clone + Ord, V: Clone + PartialEq>(
    before: &BTreeMap<K, V>,
    after: &BTreeMap<K, V>,
) -> BTreeMap<K, Change<Option<V>>> {
    let keys: BTreeSet<&K> = before.keys().chain(after.keys()).collect();
    keys.into_iter()
        .filter_map(|key| {
            let change = changed(&before.get(key), &after.get(key))?;
            Some((key.clone(), (change.0.cloned(), change.1.cloned())))
        })
        .collect()
}

/// For lists, where nothing is the same as an empty one.
fn changes<K: Clone + Ord, V: Clone + PartialEq>(
    before: &BTreeMap<K, Vec<V>>,
    after: &BTreeMap<K, Vec<V>>,
) -> BTreeMap<K, Change<Vec<V>>> {
    options(before, after)
        .into_iter()
        .map(|(key, change)| {
            let change = (change.0.unwrap_or_default(), change.1.unwrap_or_default());
            (key, change)
        })
        .collect()
}
