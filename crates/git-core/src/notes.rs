//! Notes attached to objects, in their namespaces (`refs/notes/*`).
//!
//! **Destructive**: [`set`] replaces a note, [`remove`] and [`prune`] delete notes. The caller
//! takes a restore point of the notes ref first.
//!
//! [`edit`](set) does not open an editor: the text comes from the caller.

use std::fs;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, GitErrorKind, Result},
    repo,
    runner::{Cmd, Git},
    system, text,
    validate::{Revision, checked_string, no_nul},
};

checked_string!(
    /// Full name of a notes ref, such as `refs/notes/commits`.
    NotesRef,
    "notes ref",
    |name| {
        if !name.starts_with("refs/notes/") {
            return Err("it must start with refs/notes/");
        }
        crate::validate::FullRefName::new(name)
            .map(|_| ())
            .map_err(|_| "it is not a valid ref name")
    }
);

/// A note and the object it annotates.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NoteRef {
    /// The annotated object.
    pub object: String,
    /// The blob with the text.
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NotesNamespaces {
    /// The notes refs that exist.
    pub refs: Vec<String>,
    /// The one used when none is given.
    pub default_ref: String,
}

/// `git notes`, in `namespace` or in the default one.
fn notes(cmd: Cmd, namespace: Option<&NotesRef>) -> Cmd {
    cmd.opt("--ref=", namespace)
}

pub async fn namespaces(git: &Git) -> Result<NotesNamespaces> {
    let refs = git
        .read("for-each-ref")
        .args(["--format=%(refname)", "refs/notes"])
        .run()
        .await?;
    let default_ref = git.read("notes").arg("get-ref").run().await?.text();
    Ok(NotesNamespaces {
        refs: refs.text().lines().map(str::to_owned).collect(),
        default_ref,
    })
}

/// All the notes of a namespace.
pub async fn list(git: &Git, namespace: Option<&NotesRef>) -> Result<Vec<NoteRef>> {
    let output = notes(git.read("notes"), namespace)
        .arg("list")
        .run()
        .await?;
    output
        .text()
        .lines()
        .map(|line| {
            let (note, object) = line
                .split_once(' ')
                .ok_or_else(|| GitError::parse("the notes", line))?;
            Ok(NoteRef {
                object: object.to_owned(),
                note: note.to_owned(),
            })
        })
        .collect()
}

/// The note of an object, or `None`.
pub async fn show(
    git: &Git,
    namespace: Option<&NotesRef>,
    object: &Revision,
) -> Result<Option<String>> {
    let id = object_id(git, object).await?;
    let output = notes(git.read("notes"), namespace)
        .arg("show")
        .rev(&id)
        .output()
        .await?;
    if output.success() {
        return Ok(Some(text::lossy(&output.stdout)));
    }
    // The other failures have other codes.
    if output.exit_code == Some(1) {
        return Ok(None);
    }
    Err(GitError::from_exit(
        "notes",
        "git notes show".to_owned(),
        output.exit_code,
        "",
        &output.stderr,
    ))
}

/// The object a revision names, without going through tags: notes can annotate any object.
async fn object_id(git: &Git, object: &Revision) -> Result<String> {
    Ok(git
        .read("rev-parse")
        .arg("--verify")
        .rev(object)
        .run()
        .await?
        .text())
}

/// Creates or replaces the note of an object. An empty text removes it. **Destructive** when a note
/// exists.
pub async fn set(
    git: &Git,
    namespace: Option<&NotesRef>,
    object: &Revision,
    text: &str,
) -> Result<()> {
    if text.trim().is_empty() {
        return remove(git, namespace, object).await;
    }
    let id = object_id(git, object).await?;
    notes(git.write("notes"), namespace)
        .args(["add", "--force", "--file=-"])
        .rev(&id)
        .stdin(no_nul("the note", text)?)
        .run()
        .await?;
    Ok(())
}

/// Adds a paragraph to the note of an object.
pub async fn append(
    git: &Git,
    namespace: Option<&NotesRef>,
    object: &Revision,
    text: &str,
) -> Result<()> {
    let id = object_id(git, object).await?;
    notes(git.write("notes"), namespace)
        .args(["append", "--file=-"])
        .rev(&id)
        .stdin(no_nul("the note", text)?)
        .run()
        .await?;
    Ok(())
}

/// Removes the note of an object, if it has one. **Destructive.**
pub async fn remove(git: &Git, namespace: Option<&NotesRef>, object: &Revision) -> Result<()> {
    let id = object_id(git, object).await?;
    notes(git.write("notes"), namespace)
        .args(["remove", "--ignore-missing"])
        .rev(&id)
        .run()
        .await?;
    Ok(())
}

/// Copies the note of an object to another. With `force`, over an existing note.
pub async fn copy(
    git: &Git,
    namespace: Option<&NotesRef>,
    from: &Revision,
    to: &Revision,
    force: bool,
) -> Result<()> {
    let from = object_id(git, from).await?;
    let to = object_id(git, to).await?;
    notes(git.write("notes"), namespace)
        .arg("copy")
        .arg_if(force, "--force")
        .revs([from, to])
        .run()
        .await?;
    Ok(())
}

/// Removes the notes of objects that no longer exist. **Destructive.**
pub async fn prune(git: &Git, namespace: Option<&NotesRef>) -> Result<()> {
    notes(git.write("notes"), namespace)
        .arg("prune")
        .run()
        .await?;
    Ok(())
}

/// What to do when both sides changed the note of an object.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum NotesMergeStrategy {
    /// Stop and let the user resolve.
    #[default]
    Manual,
    Ours,
    Theirs,
    Union,
    CatSortUniq,
}

impl NotesMergeStrategy {
    fn as_str(self) -> &'static str {
        match self {
            Self::Manual => "manual",
            Self::Ours => "ours",
            Self::Theirs => "theirs",
            Self::Union => "union",
            Self::CatSortUniq => "cat_sort_uniq",
        }
    }
}

/// A note to resolve, in a merge that stopped.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct NotesConflict {
    /// The annotated object.
    pub object: String,
    /// With conflict markers, unless one side removed the note.
    pub content: String,
}

/// Merges the notes of `source` into `namespace`. Returns the conflicts: if there are any, resolve
/// them with [`resolve_conflict`] then [`commit_merge`], or [`abort_merge`].
pub async fn merge(
    git: &Git,
    namespace: Option<&NotesRef>,
    source: &NotesRef,
    strategy: NotesMergeStrategy,
) -> Result<Vec<NotesConflict>> {
    let output = notes(git.write("notes"), namespace)
        .arg("merge")
        .arg(format!("--strategy={}", strategy.as_str()))
        .rev(source)
        .output()
        .await?;
    if output.success() {
        return Ok(Vec::new());
    }
    let conflicts = merge_conflicts(git).await?;
    if strategy == NotesMergeStrategy::Manual && !conflicts.is_empty() {
        return Ok(conflicts);
    }
    Err(GitError::from_exit(
        "notes",
        "git notes merge".to_owned(),
        output.exit_code,
        "",
        &output.stderr,
    ))
}

async fn worktree_of_merge(git: &Git) -> Result<std::path::PathBuf> {
    Ok(repo::git_dir(git).await?.join("NOTES_MERGE_WORKTREE"))
}

/// The namespace that the merge in progress changes.
pub async fn merge_target(git: &Git) -> Result<String> {
    Ok(git
        .read("symbolic-ref")
        .arg("NOTES_MERGE_REF")
        .run()
        .await?
        .text())
}

/// The notes still to resolve. Empty when no merge is in progress.
pub async fn merge_conflicts(git: &Git) -> Result<Vec<NotesConflict>> {
    let directory = worktree_of_merge(git).await?;
    let mut conflicts = Vec::new();
    for entry in fs::read_dir(directory).into_iter().flatten() {
        let entry = entry?;
        conflicts.push(NotesConflict {
            object: entry.file_name().to_string_lossy().into_owned(),
            content: text::lossy(&fs::read(entry.path())?),
        });
    }
    conflicts.sort_by(|a, b| a.object.cmp(&b.object));
    Ok(conflicts)
}

/// Sets the final text of a conflicting note.
pub async fn resolve_conflict(git: &Git, object: &Revision, content: &str) -> Result<()> {
    let directory = worktree_of_merge(git).await?;
    let object = object.as_str();
    if !object.bytes().all(|byte| byte.is_ascii_hexdigit()) || !directory.join(object).is_file() {
        return Err(GitError::new(
            GitErrorKind::PathNotFound,
            format!("there is no conflicting note for '{object}'"),
        ));
    }
    system::write_file(&directory.join(object), content.as_bytes())
}

pub async fn commit_merge(git: &Git) -> Result<()> {
    git.write("notes").args(["merge", "--commit"]).run().await?;
    Ok(())
}

/// **Destructive**: the resolutions are lost.
pub async fn abort_merge(git: &Git) -> Result<()> {
    git.write("notes").args(["merge", "--abort"]).run().await?;
    Ok(())
}
