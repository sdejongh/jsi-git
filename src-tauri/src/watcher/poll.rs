//! Finding changes by comparison, when the system cannot report them.

use std::{
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    path::Path,
};

use git_core::{
    Git,
    status::{StatusOptions, status},
};

use super::{Layout, Scope};

/// A number per scope, which changes with what the scope describes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Signatures([u64; Scope::ALL.len()]);

impl Signatures {
    pub async fn read(git: &Git, layout: &Layout) -> Self {
        let status = status(git, &StatusOptions::default()).await;
        let refs = git
            .read("for-each-ref")
            .arg("--format=%(if:notequals=refs/jsi-git)%(refname:rstrip=-2)%(then)%(refname) %(objectname) %(upstream)%(end)")
            .run()
            .await;
        let signature = |scope| {
            let mut hasher = DefaultHasher::new();
            let mut files = |directory: &Path, names: &[&str]| {
                for name in names {
                    stamp(&directory.join(name)).hash(&mut hasher);
                }
            };
            match scope {
                Scope::Status => {
                    if let Ok(status) = &status {
                        for file in &status.files {
                            format!("{file:?}").hash(&mut hasher);
                            // A modified file can be modified again.
                            if let Some(path) = layout
                                .worktree
                                .as_ref()
                                .and_then(|worktree| file.path.under(worktree).ok())
                            {
                                stamp(&path).hash(&mut hasher);
                            }
                        }
                    }
                }
                Scope::Refs => {
                    let refs = refs.as_ref().map(|output| &output.stdout).ok();
                    files(&layout.git_dir, &["HEAD"]);
                    refs.hash(&mut hasher);
                }
                Scope::Config => {
                    files(
                        &layout.common_dir,
                        &["config", "info/exclude", "info/attributes"],
                    );
                    files(
                        &layout.git_dir,
                        &["config.worktree", "info/sparse-checkout"],
                    );
                }
                Scope::Stash => files(
                    &layout.common_dir,
                    &["refs/stash", "logs/refs/stash", "reftable/tables.list"],
                ),
                Scope::Operation => files(
                    &layout.git_dir,
                    &[
                        "HEAD",
                        "MERGE_HEAD",
                        "CHERRY_PICK_HEAD",
                        "REVERT_HEAD",
                        "rebase-merge",
                        "rebase-merge/msgnum",
                        "rebase-apply",
                        "rebase-apply/next",
                        "sequencer/todo",
                        "BISECT_LOG",
                    ],
                ),
            }
            hasher.finish()
        };
        Self(Scope::ALL.map(signature))
    }

    pub fn differences(&self, before: &Self) -> Vec<Scope> {
        let values = self.0.iter().zip(&before.0);
        Scope::ALL
            .into_iter()
            .zip(values)
            .filter(|(_, (now, before))| now != before)
            .map(|(scope, _)| scope)
            .collect()
    }
}

/// Size and date, which change with the content.
fn stamp(path: &Path) -> Option<(u64, Option<std::time::SystemTime>)> {
    let data = fs::symlink_metadata(path).ok()?;
    Some((data.len(), data.modified().ok()))
}
