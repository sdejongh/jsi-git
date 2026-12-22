//! Creating, reading, verifying and publishing tags. Listing them is [`crate::refs::tags`].
//!
//! **Destructive**: [`delete_tag`], [`create_tag`] with `force`, and [`push_tags`] with `force` and
//! [`delete_remote_tags`] on the server. The caller takes a restore point first.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, GitErrorKind, Result},
    refs,
    runner::Git,
    sync::{self, PushForce, PushOptions, PushRef, PushResult, PushTags},
    text,
    validate::{FullRefName, RemoteName, Revision, TagName, no_nul},
};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum TagKind {
    /// A name only.
    #[default]
    Lightweight,
    /// With a message, an author and a date.
    Annotated { message: String },
    /// Signed with GPG, SSH or X.509, as configured.
    Signed {
        message: String,
        /// The configured one if not given.
        #[serde(default)]
        #[ts(optional)]
        key: Option<String>,
    },
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct CreateTagOptions {
    /// HEAD if not given.
    pub target: Option<Revision>,
    #[ts(as = "Option<_>", optional)]
    pub kind: TagKind,
    /// Replaces a tag of the same name.
    #[ts(as = "Option<_>", optional)]
    pub force: bool,
}

/// **Destructive** with `force`.
pub async fn create_tag(git: &Git, name: &TagName, options: &CreateTagOptions) -> Result<()> {
    let command = git.write("tag").arg_if(options.force, "--force");
    // `--no-sign`: `tag.gpgSign` must not change what was asked.
    let (command, message) = match &options.kind {
        TagKind::Lightweight => (command.arg("--no-sign"), None),
        TagKind::Annotated { message } => {
            (command.args(["--no-sign", "--annotate"]), Some(message))
        }
        TagKind::Signed { message, key } => {
            let command = match key {
                Some(key) => command.arg(format!("--local-user={}", no_nul("the key", key)?)),
                None => command.arg("--sign"),
            };
            (command, Some(message))
        }
    };
    let command = match message {
        Some(message) => {
            if message.trim().is_empty() {
                return Err(GitError::invalid("the tag needs a message"));
            }
            command
                // Lines starting with `#` belong to the message.
                .args(["--cleanup=whitespace", "--file=-"])
                .stdin(no_nul("the message", message)?)
        }
        None => command,
    };
    command.rev(name).revs(&options.target).run().await?;
    Ok(())
}

/// Deletes a local tag and returns the id it pointed to: the tag object if annotated.
/// **Destructive.**
pub async fn delete_tag(git: &Git, name: &TagName) -> Result<String> {
    let oid = git
        .read("rev-parse")
        .args(["--verify", "--quiet"])
        .rev(name.full_ref())
        .ok_codes(&[0, 1])
        .run()
        .await?
        .text();
    git.write("tag").arg("--delete").rev(name).run().await?;
    Ok(oid)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TagMessage {
    pub tagger_name: String,
    pub tagger_email: String,
    /// Seconds since the Unix epoch.
    pub time: Option<i64>,
    /// Without the signature.
    pub message: String,
    pub is_signed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TagDetail {
    pub name: String,
    /// The tag object if annotated, the target otherwise.
    pub oid: String,
    /// The tagged object.
    pub target: String,
    /// `commit`, `tree`, `blob` or `tag`.
    pub target_type: String,
    /// `None` for a lightweight tag.
    pub annotation: Option<TagMessage>,
}

pub async fn tag_detail(git: &Git, name: &TagName) -> Result<TagDetail> {
    let full_name = name.full_ref();
    let output = git
        .read("for-each-ref")
        .arg(
            "--format=%(refname)%00%(objecttype)%00%(objectname)%00%(*objecttype)%00\
             %(*objectname)%00%(taggername)%00%(taggeremail:trim)%00%(taggerdate:unix)%00\
             %(contents:signature)%00%(contents:subject)%00%(contents:body)%00",
        )
        .arg(&full_name)
        .run()
        .await?;
    let found = refs::parse_records(&output, |found, fields| {
        let found = text::escape(found);
        let kind = fields.next_string()?;
        let oid = fields.next_string()?;
        let target_type = fields.next_string()?;
        let target = fields.next_string()?;
        let tagger_name = text::lossy(fields.next()?);
        let tagger_email = text::lossy(fields.next()?);
        let time = fields.next_str()?.parse().ok();
        let is_signed = !fields.next()?.is_empty();
        let subject = text::lossy(fields.next()?);
        let body = text::lossy(fields.next()?);
        let is_annotated = kind == "tag";
        let message = format!("{subject}\n\n{body}").trim_end().to_owned();
        Ok((
            found,
            TagDetail {
                name: name.as_str().to_owned(),
                target: if is_annotated { target } else { oid.clone() },
                target_type: if is_annotated { target_type } else { kind },
                annotation: is_annotated.then_some(TagMessage {
                    tagger_name,
                    tagger_email,
                    time,
                    message,
                    is_signed,
                }),
                oid,
            },
        ))
    })?;
    found
        .into_iter()
        .find_map(|(found, detail)| (found == full_name).then_some(detail))
        .ok_or_else(|| {
            GitError::new(
                GitErrorKind::RevisionNotFound,
                format!("there is no tag named '{name}'"),
            )
        })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum TagSignatureStatus {
    /// Valid, by a key that is trusted.
    Good,
    /// Valid, but nothing says the key belongs to the signer.
    Untrusted,
    /// The content does not match the signature.
    Bad,
    Expired,
    Revoked,
    /// The key to check it is not available.
    UnknownKey,
    Unsigned,
    /// The program or the configuration needed to check it is missing.
    CannotCheck,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TagVerification {
    pub status: TagSignatureStatus,
    pub signer: Option<String>,
    /// Id or fingerprint of the key.
    pub key: Option<String>,
    /// What the verification program printed.
    pub output: String,
}

pub async fn verify_tag(git: &Git, name: &TagName) -> Result<TagVerification> {
    // Fails if there is no such tag, which is not a verdict.
    let detail = tag_detail(git, name).await?;
    let is_signed = detail
        .annotation
        .as_ref()
        .is_some_and(|annotation| annotation.is_signed);
    if !is_signed {
        return Ok(TagVerification {
            status: TagSignatureStatus::Unsigned,
            signer: None,
            key: None,
            output: String::new(),
        });
    }
    let oid = tag_oid(git, name).await?;
    let output = git
        .read("verify-tag")
        .arg("--raw")
        .rev(oid)
        .output()
        .await?;
    let said = format!("{}{}", output.stderr, text::lossy(&output.stdout));
    let mut verification = read_verification(&said, output.success());
    verification.output = said.trim_end().to_owned();
    Ok(verification)
}

async fn tag_oid(git: &Git, name: &TagName) -> Result<String> {
    Ok(git
        .read("rev-parse")
        .arg("--verify")
        .rev(name.full_ref())
        .run()
        .await?
        .text())
}

/// Reads the status lines of GPG, made for programs, or the sentences of `ssh-keygen`: it has
/// nothing else, and git itself reads them. An unknown one gives a signature that cannot be checked.
fn read_verification(said: &str, success: bool) -> TagVerification {
    use TagSignatureStatus::*;
    let mut status = None;
    let mut signer = None;
    let mut key = None;
    let mut untrusted = false;
    for line in said.lines() {
        if let Some(line) = line.strip_prefix("[GNUPG:] ") {
            let (word, rest) = line.split_once(' ').unwrap_or((line, ""));
            let (id, name) = rest.split_once(' ').unwrap_or((rest, ""));
            let found = match word {
                "GOODSIG" => Good,
                "BADSIG" => Bad,
                "EXPSIG" | "EXPKEYSIG" => Expired,
                "REVKEYSIG" => Revoked,
                "ERRSIG" | "NO_PUBKEY" => UnknownKey,
                "TRUST_UNDEFINED" | "TRUST_NEVER" => {
                    untrusted = true;
                    continue;
                }
                "VALIDSIG" => {
                    key = Some(id.to_owned());
                    continue;
                }
                _ => continue,
            };
            status.get_or_insert(found);
            key.get_or_insert_with(|| id.to_owned());
            if !name.is_empty() && word != "ERRSIG" {
                signer = Some(name.to_owned());
            }
        } else if let Some(rest) = line.strip_prefix("Good \"git\" signature ") {
            // `for <signer> with <type> key <fingerprint>`, or without signer when unknown.
            status = Some(Untrusted);
            if let Some((before, fingerprint)) = rest.rsplit_once(" key ") {
                key = Some(fingerprint.to_owned());
                if let Some(principal) = before.strip_prefix("for ") {
                    signer = principal
                        .rsplit_once(" with ")
                        .map(|(name, _)| name.to_owned());
                    status = Some(Good);
                }
            }
        } else if line.contains("Signature verification failed")
            || line.contains("incorrect signature")
        {
            status = Some(Bad);
        }
    }
    let status = match status {
        Some(Good) if untrusted => Untrusted,
        Some(Good) if !success => Untrusted,
        Some(status) => status,
        None => CannotCheck,
    };
    TagVerification {
        status,
        signer,
        key,
        output: String::new(),
    }
}

/// Publishes tags. `force` moves those that exist on the server: **destructive**.
pub async fn push_tags(
    git: &Git,
    remote: &RemoteName,
    names: &[TagName],
    force: bool,
) -> Result<PushResult> {
    let force = if force { PushForce::Yes } else { PushForce::No };
    let refs = tag_refs(names, |name| Some(name.clone().into()), &force)?;
    push_refs(git, remote, &refs).await
}

/// Deletes tags on the server. **Destructive.**
pub async fn delete_remote_tags(
    git: &Git,
    remote: &RemoteName,
    names: &[TagName],
) -> Result<PushResult> {
    let refs = tag_refs(names, |_| None, &PushForce::No)?;
    push_refs(git, remote, &refs).await
}

fn tag_refs(
    names: &[TagName],
    source: impl Fn(&TagName) -> Option<Revision>,
    force: &PushForce,
) -> Result<Vec<PushRef>> {
    names
        .iter()
        .map(|name| {
            Ok(PushRef {
                source: source(name),
                destination: FullRefName::new(name.full_ref())?,
                force: force.clone(),
            })
        })
        .collect()
}

async fn push_refs(git: &Git, remote: &RemoteName, refs: &[PushRef]) -> Result<PushResult> {
    let options = PushOptions {
        tags: PushTags::None,
        ..PushOptions::default()
    };
    sync::push(git, remote, refs, &options).await
}
