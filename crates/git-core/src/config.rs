//! Git configuration, identity, aliases, `mailmap` and attributes files.
//!
//! What is returned for display has its secrets masked. See [`ConfigEntry::is_masked`].
//!
//! **Runs programs**: many settings name a program that git later runs. Entries that do are marked
//! with [`ConfigEntry::runs_program`] (see [`runs_program`]); the UI should warn before writing one.
//! The functions of this module run none of them.
//!
//! **Destructive**: `unset_*`, `remove_section`, `replace_all`, `write_mailmap` and
//! `write_attributes` lose settings or content. Configuration is not covered by restore points.

use std::{
    ffi::OsString,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, GitErrorKind, Result},
    parse::split_once,
    path::{RepoPath, os_string_from_bytes},
    repo,
    runner::{Cmd, Feature, Git, redact},
    system, text,
    validate::{checked_string, no_nul},
};

const MASK: &str = "***";

checked_string!(
    /// Name of a setting, such as `user.name` or `remote.origin.url`.
    ConfigKey,
    "setting name",
    |key| {
        let Some((section, rest)) = key.split_once('.') else {
            return Err("a section and a name are expected");
        };
        let name = rest.rsplit('.').next().unwrap_or_default();
        let plain = |text: &str| {
            !text.is_empty() && text.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        };
        if !plain(section) || section.starts_with('-') {
            return Err("invalid section");
        }
        if !plain(name) || !name.starts_with(|c: char| c.is_ascii_alphabetic()) {
            return Err("invalid name");
        }
        if key.contains(['\n', '\0']) {
            return Err("it contains a line break");
        }
        Ok(())
    }
);

checked_string!(
    /// Name of a section, such as `remote.origin` or `alias`.
    ConfigSection,
    "section name",
    |name| {
        let section = name.split('.').next().unwrap_or_default();
        if section.is_empty()
            || section.starts_with('-')
            || !section
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-')
        {
            return Err("invalid section");
        }
        if name.contains(['\n', '\0']) {
            return Err("it contains a line break");
        }
        Ok(())
    }
);

/// Where a setting comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum ConfigScope {
    System,
    Global,
    Local,
    Worktree,
}

/// The file to change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum ConfigTarget {
    System,
    Global,
    Local,
    /// Needs `extensions.worktreeConfig` when there are several worktrees.
    Worktree,
    /// Any file, typically an included one. An absolute path.
    File {
        path: String,
    },
}

impl ConfigTarget {
    fn apply(&self, cmd: Cmd) -> Result<Cmd> {
        Ok(match self {
            Self::System => cmd.arg("--system"),
            Self::Global => cmd.arg("--global"),
            Self::Local => cmd.arg("--local"),
            Self::Worktree => cmd.arg("--worktree"),
            Self::File { path } => {
                system::absolute(path.as_ref())?;
                cmd.arg(format!("--file={}", no_nul("the file", path)?))
            }
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ConfigEntry {
    /// Section and name in lower case, subsection as written.
    pub key: String,
    /// `None` for a name without `=`, which means true.
    pub value: Option<String>,
    pub scope: ConfigScope,
    /// The file that defines it, or what git calls it for another origin such as `blob:...`.
    pub origin: String,
    /// Whether the key or the value had a secret, replaced by `***`.
    pub is_masked: bool,
    /// Whether git runs the value as a program or through a shell.
    pub runs_program: bool,
}

/// Every setting that applies here, in the order git reads them: the last one wins. Includes are
/// followed. Works outside of a repository, without the local settings.
pub async fn entries(git: &Git) -> Result<Vec<ConfigEntry>> {
    Ok(raw_entries(git).await?.into_iter().map(mask).collect())
}

/// The entries with their secrets. Never give these to the UI.
async fn raw_entries(git: &Git) -> Result<Vec<ConfigEntry>> {
    let output = git
        .read("config")
        .args([
            "--list",
            "--null",
            "--show-scope",
            "--show-origin",
            "--includes",
        ])
        .run()
        .await?;
    let mut fields = output.nul_fields();
    let mut entries = Vec::new();
    while let Some(scope) = fields.next() {
        let (Some(origin), Some(setting)) = (fields.next(), fields.next()) else {
            return Err(GitError::parse("the configuration", "a field is missing"));
        };
        let scope = match scope {
            b"system" => ConfigScope::System,
            b"global" => ConfigScope::Global,
            b"local" => ConfigScope::Local,
            b"worktree" => ConfigScope::Worktree,
            // What the runner itself sets for its commands.
            _ => continue,
        };
        let (key, value) = match split_once(setting, b'\n') {
            Some((key, value)) => (key, Some(text::lossy(value))),
            None => (setting, None),
        };
        let key = text::lossy(key);
        let origin = match origin.strip_prefix(b"file:") {
            Some(path) => {
                let path = PathBuf::from(os_string_from_bytes(path.to_vec())?);
                // Local files are relative to the worktree.
                git.cwd().join(path).to_string_lossy().into_owned()
            }
            None => text::lossy(origin),
        };
        entries.push(ConfigEntry {
            runs_program: value
                .as_deref()
                .is_some_and(|value| runs_program(&key, value)),
            key,
            value,
            scope,
            origin,
            is_masked: false,
        });
    }
    Ok(entries)
}

fn mask(mut entry: ConfigEntry) -> ConfigEntry {
    let key = redact(&entry.key);
    let value = entry
        .value
        .as_deref()
        .map(|value| mask_value(&entry.key, value));
    entry.is_masked = key != entry.key || value != entry.value;
    entry.key = key;
    entry.value = value;
    entry
}

/// Whether the whole value of this setting is a secret.
fn is_secret_key(key: &str) -> bool {
    let key = key.to_ascii_lowercase();
    let name = key.rsplit('.').next().unwrap_or_default();
    name == "extraheader"
        || name == "pass"
        || name == "smtppass"
        || ["password", "token", "secret", "apikey"]
            .iter()
            .any(|word| name.contains(word))
}

/// The value as it can be displayed.
pub fn mask_value(key: &str, value: &str) -> String {
    if value.is_empty() {
        return String::new();
    }
    if is_secret_key(key) {
        return MASK.to_owned();
    }
    // A proxy can be written without a scheme, as `user:password@host`.
    if key.to_ascii_lowercase().ends_with("proxy")
        && !value.contains("://")
        && let Some((_, host)) = value.rsplit_once('@')
    {
        return format!("{MASK}@{host}");
    }
    redact(value)
}

/// Whether git runs this setting as a program or a shell command.
pub fn runs_program(key: &str, value: &str) -> bool {
    let key = key.to_ascii_lowercase();
    let section = key.split('.').next().unwrap_or_default();
    let name = key.rsplit('.').next().unwrap_or_default();
    let is_bool = matches!(
        value.to_ascii_lowercase().as_str(),
        "" | "true" | "false" | "yes" | "no" | "on" | "off" | "0" | "1"
    );
    match section {
        "alias" => value.starts_with('!'),
        "submodule" => name == "update" && value.starts_with('!'),
        "core" => match name {
            "fsmonitor" => !is_bool,
            "sshcommand"
            | "hookspath"
            | "pager"
            | "editor"
            | "askpass"
            | "gitproxy"
            | "alternaterefscommand" => true,
            _ => false,
        },
        "pager" => !is_bool,
        "filter" => matches!(name, "clean" | "smudge" | "process"),
        "diff" => matches!(name, "external" | "command" | "textconv"),
        "difftool" | "mergetool" | "browser" | "man" => matches!(name, "cmd" | "path"),
        "merge" => name == "driver",
        "gpg" => matches!(name, "program" | "defaultkeycommand"),
        "credential" => name == "helper",
        "sequence" => name == "editor",
        "interactive" => name == "difffilter",
        "remote" => matches!(name, "uploadpack" | "receivepack" | "vcs"),
        "uploadpack" => name == "packobjectshook",
        "gc" => name == "recentobjectshook",
        "imap" => name == "tunnel",
        "sendemail" => {
            matches!(name, "tocmd" | "cccmd" | "headercmd" | "sendmailcmd")
                // A path is run as a sendmail program.
                || (name == "smtpserver" && (value.starts_with('/') || value.contains('\\')))
        }
        "trailer" => matches!(name, "command" | "cmd"),
        "instaweb" => matches!(name, "httpd" | "browser"),
        "tar" | "hook" => name == "command",
        "web" => name == "browser",
        "protocol" => key == "protocol.ext.allow" && value != "never",
        _ => false,
    }
}

/// The values of a setting, masked for display, in the order git reads them.
pub async fn get_all(git: &Git, key: &ConfigKey) -> Result<Vec<ConfigEntry>> {
    let wanted = canonical(key.as_str());
    Ok(entries(git)
        .await?
        .into_iter()
        .filter(|entry| entry.key == redact(&wanted))
        .collect())
}

/// Git prints section and name in lower case.
fn canonical(key: &str) -> String {
    match (key.split_once('.'), key.rsplit_once('.')) {
        (Some((section, rest)), Some((_, name))) => {
            let subsection = &rest[..rest.len() - name.len()];
            format!(
                "{}.{subsection}{}",
                section.to_ascii_lowercase(),
                name.to_ascii_lowercase()
            )
        }
        _ => key.to_owned(),
    }
}

/// A key that was displayed with a secret masked, such as `url.https://***@host/.insteadof`.
async fn unmasked(git: &Git, key: &ConfigKey) -> Result<String> {
    if !key.as_str().contains(MASK) {
        return Ok(key.as_str().to_owned());
    }
    let mut found: Vec<String> = raw_entries(git)
        .await?
        .into_iter()
        .filter(|entry| redact(&entry.key) == key.as_str())
        .map(|entry| entry.key)
        .collect();
    found.sort();
    found.dedup();
    match found.pop() {
        Some(real) if found.is_empty() => Ok(real),
        _ => Err(GitError::invalid(
            "this setting name is masked and cannot be told apart from others",
        )),
    }
}

/// A `git config` command that changes `target`.
fn command(git: &Git, target: &ConfigTarget) -> Result<Cmd> {
    target.apply(git.write("config"))
}

/// Refuses to write back a masked value, which would destroy the secret it stands for.
async fn check_new_value(git: &Git, key: &str, value: &str) -> Result<()> {
    no_nul("the value", value)?;
    if value.contains(MASK)
        && raw_entries(git).await?.iter().any(|entry| {
            entry.value.as_deref().is_some_and(|current| {
                entry.key == canonical(key)
                    && current != value
                    && mask_value(&entry.key, current) == value
            })
        })
    {
        return Err(GitError::invalid(
            "this is the masked form of the current value: type the real one",
        ));
    }
    Ok(())
}

fn value_arg(cmd: Cmd, key: &str, value: &str) -> Cmd {
    if mask_value(key, value) == value {
        cmd.arg(value)
    } else {
        cmd.secret_arg(value)
    }
}

async fn change(cmd: Cmd) -> Result<()> {
    // 5: nothing to unset, or several values where one is expected.
    let output = cmd.ok_codes(&[0, 5]).run().await?;
    if output.success() {
        return Ok(());
    }
    Err(GitError::new(
        GitErrorKind::InvalidInput,
        "the setting is not set, or has several values",
    ))
}

/// Sets a setting that has at most one value. Fails if it has several.
pub async fn set(git: &Git, target: &ConfigTarget, key: &ConfigKey, value: &str) -> Result<()> {
    let key = unmasked(git, key).await?;
    check_new_value(git, &key, value).await?;
    change(value_arg(command(git, target)?.arg(&key), &key, value)).await
}

/// Adds a value to a setting, keeping the others.
pub async fn add(git: &Git, target: &ConfigTarget, key: &ConfigKey, value: &str) -> Result<()> {
    let key = unmasked(git, key).await?;
    check_new_value(git, &key, value).await?;
    let cmd = command(git, target)?.arg("--add").arg(&key);
    change(value_arg(cmd, &key, value)).await
}

/// Replaces all the values of a setting by one. **Destructive.**
pub async fn replace_all(
    git: &Git,
    target: &ConfigTarget,
    key: &ConfigKey,
    value: &str,
) -> Result<()> {
    let key = unmasked(git, key).await?;
    check_new_value(git, &key, value).await?;
    let cmd = command(git, target)?.arg("--replace-all").arg(&key);
    change(value_arg(cmd, &key, value)).await
}

/// Replaces the values equal to `old`, and only those.
pub async fn replace_value(
    git: &Git,
    target: &ConfigTarget,
    key: &ConfigKey,
    old: &str,
    new: &str,
) -> Result<()> {
    let key = unmasked(git, key).await?;
    check_new_value(git, &key, new).await?;
    no_nul("the value", old)?;
    let cmd = command(git, target)?
        .args(["--fixed-value", "--replace-all"])
        .arg(&key);
    let cmd = value_arg(cmd, &key, new);
    change(value_arg(cmd, &key, old)).await
}

/// Removes all the values of a setting. **Destructive.**
pub async fn unset_all(git: &Git, target: &ConfigTarget, key: &ConfigKey) -> Result<()> {
    let key = unmasked(git, key).await?;
    change(command(git, target)?.arg("--unset-all").arg(key)).await
}

/// Removes the values equal to `value`. **Destructive.**
pub async fn unset_value(
    git: &Git,
    target: &ConfigTarget,
    key: &ConfigKey,
    value: &str,
) -> Result<()> {
    let key = unmasked(git, key).await?;
    no_nul("the value", value)?;
    let cmd = command(git, target)?
        .args(["--fixed-value", "--unset-all"])
        .arg(&key);
    change(value_arg(cmd, &key, value)).await
}

pub async fn rename_section(
    git: &Git,
    target: &ConfigTarget,
    old: &ConfigSection,
    new: &ConfigSection,
) -> Result<()> {
    command(git, target)?
        .arg("--rename-section")
        .arg(old)
        .arg(new)
        .run()
        .await?;
    Ok(())
}

/// **Destructive.**
pub async fn remove_section(
    git: &Git,
    target: &ConfigTarget,
    section: &ConfigSection,
) -> Result<()> {
    command(git, target)?
        .arg("--remove-section")
        .arg(section)
        .run()
        .await?;
    Ok(())
}

/// Includes another configuration file, always or when `condition` holds, such as `gitdir:~/work/`
/// or `onbranch:main`. The included file is trusted like the rest of the configuration.
pub async fn add_include(
    git: &Git,
    target: &ConfigTarget,
    condition: Option<&str>,
    path: &str,
) -> Result<()> {
    let key = match condition {
        Some(condition) => ConfigKey::new(format!("includeIf.{condition}.path"))?,
        None => ConfigKey::new("include.path")?,
    };
    add(git, target, &key, path).await
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ConfigAlias {
    pub name: String,
    /// Masked like any value.
    pub command: String,
    pub scope: ConfigScope,
    /// `!` aliases run any shell command.
    pub runs_shell: bool,
}

/// The aliases in effect, by name.
pub async fn aliases(git: &Git) -> Result<Vec<ConfigAlias>> {
    let mut found = std::collections::BTreeMap::new();
    for entry in entries(git).await? {
        if let (Some(name), Some(command)) = (entry.key.strip_prefix("alias."), entry.value) {
            found.insert(
                name.to_owned(),
                ConfigAlias {
                    name: name.to_owned(),
                    runs_shell: command.starts_with('!'),
                    command,
                    scope: entry.scope,
                },
            );
        }
    }
    Ok(found.into_values().collect())
}

/// Who commits are made as. Each field comes with the scope that decides it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GitIdentity {
    pub name: Option<IdentityValue>,
    pub email: Option<IdentityValue>,
    pub signing_key: Option<IdentityValue>,
    /// `openpgp` if not set, `ssh` or `x509`.
    pub signing_format: Option<IdentityValue>,
    pub sign_commits: Option<IdentityValue>,
    pub sign_tags: Option<IdentityValue>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct IdentityValue {
    pub value: String,
    pub scope: ConfigScope,
}

pub async fn identity(git: &Git) -> Result<GitIdentity> {
    let mut identity = GitIdentity::default();
    for entry in entries(git).await? {
        let field = match entry.key.as_str() {
            "user.name" => &mut identity.name,
            "user.email" => &mut identity.email,
            "user.signingkey" => &mut identity.signing_key,
            "gpg.format" => &mut identity.signing_format,
            "commit.gpgsign" => &mut identity.sign_commits,
            "tag.gpgsign" => &mut identity.sign_tags,
            _ => continue,
        };
        *field = Some(IdentityValue {
            value: entry.value.unwrap_or_else(|| "true".to_owned()),
            scope: entry.scope,
        });
    }
    Ok(identity)
}

/// An identity to write. A field left out is removed, so that a wider scope applies.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct IdentityProfile {
    pub name: Option<String>,
    pub email: Option<String>,
    pub signing_key: Option<String>,
    pub signing_format: Option<String>,
    pub sign_commits: Option<bool>,
    pub sign_tags: Option<bool>,
}

/// Writes the identity of one scope, usually [`ConfigTarget::Local`].
pub async fn set_identity(
    git: &Git,
    target: &ConfigTarget,
    profile: &IdentityProfile,
) -> Result<()> {
    let flag = |value: Option<bool>| value.map(|value| value.to_string());
    for (key, value) in [
        ("user.name", profile.name.clone()),
        ("user.email", profile.email.clone()),
        ("user.signingkey", profile.signing_key.clone()),
        ("gpg.format", profile.signing_format.clone()),
        ("commit.gpgsign", flag(profile.sign_commits)),
        ("tag.gpgsign", flag(profile.sign_tags)),
    ] {
        let cmd = command(git, target)?;
        match value {
            Some(value) => {
                no_nul("the value", &value)?;
                change(cmd.arg("--replace-all").arg(key).arg(value)).await?;
            }
            // 5: it was not set.
            None => {
                cmd.arg("--unset-all")
                    .arg(key)
                    .ok_codes(&[0, 5])
                    .run()
                    .await?;
            }
        }
    }
    Ok(())
}

/// The `.mailmap` of the worktree, empty if there is none.
pub async fn read_mailmap(git: &Git) -> Result<String> {
    let path = git.cwd().join(".mailmap");
    system::refuse_symlinks(git.cwd(), ".mailmap".as_ref())?;
    Ok(text::lossy(
        &system::read_optional(&path)?.unwrap_or_default(),
    ))
}

/// **Destructive.** The file must have been read as UTF-8 without loss.
pub async fn write_mailmap(git: &Git, content: &str) -> Result<()> {
    system::refuse_symlinks(git.cwd(), ".mailmap".as_ref())?;
    system::write_file(&git.cwd().join(".mailmap"), content.as_bytes())
}

/// Who `Name <email>` or `<email>` stands for, according to the mailmaps.
pub async fn check_mailmap(git: &Git, contacts: &[String]) -> Result<Vec<String>> {
    if contacts.is_empty() {
        return Ok(Vec::new());
    }
    let mut input = String::new();
    for contact in contacts {
        if contact.contains(['\n', '\0']) || !contact.ends_with('>') || !contact.contains('<') {
            return Err(GitError::invalid(format!(
                "'{}' is not of the form 'Name <email>'",
                contact.escape_debug()
            )));
        }
        input.push_str(contact);
        input.push('\n');
    }
    let output = git
        .read("check-mailmap")
        .arg("--stdin")
        .stdin(input)
        .run()
        .await?;
    Ok(output.text().lines().map(str::to_owned).collect())
}

/// A file that gives attributes to paths.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum AttributesFile {
    /// `.gitattributes` in a directory of the worktree, the root if not given. Shared.
    Worktree {
        #[serde(default)]
        #[ts(optional)]
        directory: Option<RepoPath>,
    },
    /// `.git/info/attributes`: this repository, not shared.
    Info,
    /// `core.attributesFile`: all repositories of the user.
    Global,
}

async fn attributes_path(git: &Git, file: &AttributesFile) -> Result<PathBuf> {
    Ok(match file {
        AttributesFile::Worktree { directory } => {
            let relative = match directory {
                Some(directory) => PathBuf::from(directory.to_os_string()?),
                None => PathBuf::new(),
            }
            .join(".gitattributes");
            system::refuse_symlinks(git.cwd(), &relative)?;
            git.cwd().join(relative)
        }
        AttributesFile::Info => repo::open(git)
            .await?
            .common_dir
            .join("info")
            .join("attributes"),
        AttributesFile::Global => {
            let cmd = if git.supports(Feature::GlobalAttributesPath) {
                git.read("var").arg("GIT_ATTR_GLOBAL")
            } else {
                // The same rule. Git replaces the `~`.
                let mut default = OsString::from("--default=");
                match git.var("XDG_CONFIG_HOME").filter(|home| !home.is_empty()) {
                    Some(home) => default.push(Path::new(&home).join("git/attributes")),
                    None => default.push("~/.config/git/attributes"),
                }
                git.read("config")
                    .arg("--type=path")
                    .arg(default)
                    .args(["--get", "core.attributesFile"])
            };
            let mut path = cmd.run().await?.stdout;
            path.pop();
            PathBuf::from(os_string_from_bytes(path)?)
        }
    })
}

/// The content of an attributes file, empty if there is none.
pub async fn read_attributes(git: &Git, file: &AttributesFile) -> Result<String> {
    let path = attributes_path(git, file).await?;
    Ok(text::lossy(
        &system::read_optional(&path)?.unwrap_or_default(),
    ))
}

/// **Destructive.** An attribute can select a filter or a diff program of the configuration.
pub async fn write_attributes(git: &Git, file: &AttributesFile, content: &str) -> Result<()> {
    let path = attributes_path(git, file).await?;
    system::write_file(&path, content.as_bytes())
}
