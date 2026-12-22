//! Replacement refs (`refs/replace/*`): git reads one object in place of another, everywhere,
//! without rewriting history. Grafts are replacements of commits with other parents.
//!
//! **Destructive**: [`delete`], and every creation with `force`, lose the previous replacement. The
//! caller takes a restore point first.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, Result},
    refs::parse_records,
    runner::Git,
    text,
    validate::Revision,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Replacement {
    /// The object that is replaced.
    pub original: String,
    /// The object read in its place.
    pub replacement: String,
    /// `commit`, `tree`, `blob` or `tag`.
    pub kind: String,
}

pub async fn list(git: &Git) -> Result<Vec<Replacement>> {
    let output = git
        .read("for-each-ref")
        // Otherwise the type read could be that of a further replacement.
        .env("GIT_NO_REPLACE_OBJECTS", "1")
        .args([
            "--format=%(refname)%00%(objectname)%00%(objecttype)%00",
            "refs/replace",
        ])
        .run()
        .await?;
    parse_records(&output, |name, fields| {
        let name = text::escape(name);
        Ok(Replacement {
            original: name.trim_start_matches("refs/replace/").to_owned(),
            replacement: fields.next_string()?,
            kind: fields.next_string()?,
        })
    })
}

/// The id of the object a revision names, as it is really stored.
async fn object_id(git: &Git, revision: &Revision) -> Result<String> {
    Ok(git
        .read("rev-parse")
        .env("GIT_NO_REPLACE_OBJECTS", "1")
        .arg("--verify")
        .rev(revision)
        .run()
        .await?
        .text())
}

/// Makes git read `replacement` in place of `object`. Both must be of the same type.
pub async fn create(
    git: &Git,
    object: &Revision,
    replacement: &Revision,
    force: bool,
) -> Result<()> {
    let object = object_id(git, object).await?;
    let replacement = object_id(git, replacement).await?;
    git.write("replace")
        .arg_if(force, "--force")
        .revs([object, replacement])
        .run()
        .await?;
    Ok(())
}

/// Gives a commit other parents, or none. A signature of the commit is lost.
pub async fn graft(git: &Git, commit: &Revision, parents: &[Revision], force: bool) -> Result<()> {
    let mut ids = vec![object_id(git, commit).await?];
    for parent in parents {
        ids.push(object_id(git, parent).await?);
    }
    git.write("replace")
        .arg_if(force, "--force")
        .arg("--graft")
        .revs(ids)
        .run()
        .await?;
    Ok(())
}

/// Replaces an object by an edited copy of it, without an editor. `content` is the raw object, as
/// `cat-file <type>` prints it: for a commit, its headers, an empty line and the message. Returns
/// the id of the new object.
pub async fn edit(git: &Git, object: &Revision, content: Vec<u8>, force: bool) -> Result<String> {
    let id = object_id(git, object).await?;
    let kind = git
        .read("cat-file")
        .env("GIT_NO_REPLACE_OBJECTS", "1")
        .arg("-t")
        .rev(&id)
        .run()
        .await?
        .text();
    if kind == "tree" {
        return Err(GitError::invalid("a tree cannot be edited as text"));
    }
    // `hash-object` checks that commits and tags are well formed.
    let new = git
        .write("hash-object")
        .args(["-w", "--stdin", &format!("-t{kind}")])
        .stdin(content)
        .run()
        .await?
        .text();
    git.write("replace")
        .arg_if(force, "--force")
        .revs([&id, &new])
        .run()
        .await?;
    Ok(new)
}

/// Removes the replacement of an object. **Destructive.**
pub async fn delete(git: &Git, original: &Revision) -> Result<()> {
    let id = object_id(git, original).await?;
    git.write("replace").arg("--delete").rev(id).run().await?;
    Ok(())
}

/// Turns the obsolete `info/grafts` file into replacement refs.
pub async fn convert_graft_file(git: &Git) -> Result<()> {
    git.write("replace")
        .arg("--convert-graft-file")
        .run()
        .await?;
    Ok(())
}
