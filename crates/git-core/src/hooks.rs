//! Client and server hooks of a repository.
//!
//! The directory is the one git uses, so `core.hooksPath` is honoured. To change it, set that
//! setting with [`crate::config`].
//!
//! **Runs programs**: [`run`] executes the hook. [`write`], [`enable`] and [`create_from_sample`]
//! install code that git runs later, on commits, pushes and so on.
//!
//! **Destructive**: [`write`] and [`delete`] lose the previous content of a hook. Restore points do
//! not cover hooks.
//!
//! On Windows there is no executable bit: a hook is disabled by renaming it to `<name>.disabled`.

use std::{
    fs,
    ops::ControlFlow,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, GitErrorKind, Result},
    path::os_string_from_bytes,
    repo,
    runner::{Git, StreamEvent},
    system, text,
    validate::{checked_string, no_nul},
};

/// What [`HookRun::output`] keeps at most.
const MAX_HOOK_OUTPUT: usize = 1024 * 1024;

checked_string!(
    /// Name of a hook, such as `pre-commit`.
    HookName,
    "hook name",
    |name| {
        if name.is_empty() || name.starts_with('-') {
            return Err("it is empty or starts with '-'");
        }
        if !name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        {
            return Err("only lower case letters, digits and '-' are allowed");
        }
        Ok(())
    }
);

/// The hooks git knows, listed even when they do not exist.
const KNOWN: &[&str] = &[
    "applypatch-msg",
    "pre-applypatch",
    "post-applypatch",
    "pre-commit",
    "pre-merge-commit",
    "prepare-commit-msg",
    "commit-msg",
    "post-commit",
    "pre-rebase",
    "post-checkout",
    "post-merge",
    "pre-push",
    "pre-receive",
    "update",
    "proc-receive",
    "post-receive",
    "post-update",
    "reference-transaction",
    "push-to-checkout",
    "pre-auto-gc",
    "post-rewrite",
    "sendemail-validate",
    "fsmonitor-watchman",
    "post-index-change",
    "p4-changelist",
    "p4-prepare-changelist",
    "p4-post-changelist",
    "p4-pre-submit",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum HookState {
    /// Git runs it.
    Active,
    /// It exists but git ignores it: not executable, or renamed to `.disabled`.
    Disabled,
    /// Only a `.sample` file exists.
    Sample,
    Missing,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Hook {
    pub name: String,
    pub state: HookState,
    pub has_sample: bool,
    /// Writing it changes the target of the link.
    pub is_symlink: bool,
    /// Where it is, or would be.
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Hooks {
    pub directory: String,
    /// `core.hooksPath` as configured. It overrides the directory of the repository.
    pub configured_path: Option<String>,
    pub hooks: Vec<Hook>,
}

/// The directory git takes hooks from.
pub async fn directory(git: &Git) -> Result<PathBuf> {
    let mut path = git
        .read("rev-parse")
        .args(["--path-format=absolute", "--git-path", "hooks"])
        .run()
        .await?
        .stdout;
    if path.last() == Some(&b'\n') {
        path.pop();
    }
    // A relative `core.hooksPath` is relative to where hooks run: the root of the worktree.
    Ok(git.cwd().join(os_string_from_bytes(path)?))
}

/// The known hooks, then any other file of the directory.
pub async fn list(git: &Git) -> Result<Hooks> {
    let directory = directory(git).await?;
    let configured = git
        .read("config")
        .args(["--null", "--get", "core.hooksPath"])
        .ok_codes(&[0, 1])
        .run()
        .await?;
    let mut names: Vec<String> = KNOWN.iter().map(|name| (*name).to_owned()).collect();
    let mut others = Vec::new();
    for entry in fs::read_dir(&directory).into_iter().flatten().flatten() {
        if !entry.path().is_file() {
            continue;
        }
        let file = entry.file_name().to_string_lossy().into_owned();
        let name = file
            .strip_suffix(".sample")
            .or_else(|| file.strip_suffix(".disabled"))
            .unwrap_or(&file);
        if HookName::new(name).is_ok() && !names.iter().any(|known| known == name) {
            others.push(name.to_owned());
        }
    }
    others.sort();
    others.dedup();
    names.extend(others);
    let samples = sample_directories(git, &directory).await?;
    let hooks = names
        .into_iter()
        .map(|name| inspect(&directory, &samples, name))
        .collect();
    Ok(Hooks {
        directory: directory.to_string_lossy().into_owned(),
        configured_path: configured.nul_fields().next().map(text::lossy),
        hooks,
    })
}

/// Where samples are looked for: beside the hooks, then in the repository, which is where git
/// installs them even when `core.hooksPath` points elsewhere.
async fn sample_directories(git: &Git, directory: &Path) -> Result<Vec<PathBuf>> {
    let own = repo::open(git).await?.common_dir.join("hooks");
    Ok(vec![directory.to_owned(), own])
}

fn find_sample(samples: &[PathBuf], name: &str) -> Option<PathBuf> {
    samples
        .iter()
        .map(|directory| directory.join(format!("{name}.sample")))
        .find(|path| path.is_file())
}

fn disabled_path(directory: &Path, name: &str) -> PathBuf {
    directory.join(format!("{name}.disabled"))
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    path.metadata()
        .is_ok_and(|meta| meta.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn is_executable(_path: &Path) -> bool {
    true
}

#[cfg(unix)]
fn set_executable(path: &Path, executable: bool) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let mut permissions = path.metadata()?.permissions();
    let mode = permissions.mode();
    permissions.set_mode(if executable {
        mode | 0o755
    } else {
        mode & !0o111
    });
    fs::set_permissions(path, permissions)?;
    Ok(())
}

#[cfg(not(unix))]
fn set_executable(_path: &Path, _executable: bool) -> Result<()> {
    Ok(())
}

fn inspect(directory: &Path, samples: &[PathBuf], name: String) -> Hook {
    let path = directory.join(&name);
    let disabled = disabled_path(directory, &name);
    let has_sample = find_sample(samples, &name).is_some();
    let (state, path) = if path.is_file() {
        let state = if is_executable(&path) {
            HookState::Active
        } else {
            HookState::Disabled
        };
        (state, path)
    } else if disabled.is_file() {
        (HookState::Disabled, disabled)
    } else if has_sample {
        (HookState::Sample, path)
    } else {
        (HookState::Missing, path)
    };
    Hook {
        is_symlink: path
            .symlink_metadata()
            .is_ok_and(|meta| meta.file_type().is_symlink()),
        path: path.to_string_lossy().into_owned(),
        name,
        state,
        has_sample,
    }
}

/// The file of an existing hook, enabled or not.
async fn existing(git: &Git, name: &HookName) -> Result<PathBuf> {
    let directory = directory(git).await?;
    let path = directory.join(name.as_str());
    let disabled = disabled_path(&directory, name.as_str());
    if path.is_file() {
        Ok(path)
    } else if disabled.is_file() {
        Ok(disabled)
    } else {
        Err(GitError::new(
            GitErrorKind::PathNotFound,
            format!("there is no hook '{name}'"),
        ))
    }
}

/// The content of a hook, or of its sample if there is no hook.
pub async fn read(git: &Git, name: &HookName) -> Result<String> {
    let path = match existing(git, name).await {
        Ok(path) => path,
        Err(error) => {
            let directory = directory(git).await?;
            let samples = sample_directories(git, &directory).await?;
            find_sample(&samples, name.as_str()).ok_or(error)?
        }
    };
    Ok(text::lossy(&fs::read(path)?))
}

/// Writes a hook. A new one is enabled or not according to `enable`; an existing one keeps its
/// state unless `enable` is true. **Destructive**, and installs a program.
pub async fn write(git: &Git, name: &HookName, content: &str, enable: bool) -> Result<()> {
    let found = existing(git, name).await.ok();
    let path = match &found {
        Some(path) => path.clone(),
        None => directory(git).await?.join(name.as_str()),
    };
    system::write_file(&path, content.as_bytes())?;
    if enable {
        self::enable(git, name).await
    } else if found.is_none() {
        self::disable(git, name).await
    } else {
        Ok(())
    }
}

/// Makes git run the hook. **Installs a program.**
pub async fn enable(git: &Git, name: &HookName) -> Result<()> {
    let mut path = existing(git, name).await?;
    let target = directory(git).await?.join(name.as_str());
    if path != target {
        fs::rename(&path, &target)?;
        path = target;
    }
    set_executable(&path, true)
}

pub async fn disable(git: &Git, name: &HookName) -> Result<()> {
    let path = existing(git, name).await?;
    if cfg!(windows) {
        let target = disabled_path(&directory(git).await?, name.as_str());
        if path != target {
            fs::rename(path, target)?;
        }
        Ok(())
    } else {
        set_executable(&path, false)
    }
}

/// Copies the sample of a hook and enables it. Fails if the hook exists.
pub async fn create_from_sample(git: &Git, name: &HookName) -> Result<()> {
    if existing(git, name).await.is_ok() {
        return Err(GitError::new(
            GitErrorKind::AlreadyExists,
            format!("the hook '{name}' already exists"),
        ));
    }
    let directory = directory(git).await?;
    let samples = sample_directories(git, &directory).await?;
    let sample = find_sample(&samples, name.as_str()).ok_or_else(|| {
        GitError::new(
            GitErrorKind::PathNotFound,
            format!("there is no sample for the hook '{name}'"),
        )
    })?;
    write(git, name, &text::lossy(&fs::read(sample)?), true).await
}

/// **Destructive.**
pub async fn delete(git: &Git, name: &HookName) -> Result<()> {
    fs::remove_file(existing(git, name).await?)?;
    Ok(())
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct RunHookOptions {
    /// Arguments of the hook.
    #[ts(as = "Option<_>", optional)]
    pub args: Vec<String>,
    /// File given to the hook on its standard input.
    pub stdin_file: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct HookRun {
    pub exit_code: Option<i32>,
    /// Both outputs of the hook.
    pub output: String,
}

/// Runs a hook with `git hook run`. A hook that fails is a result, not an error. **Runs a
/// program.** Cancellable.
pub async fn run(git: &Git, name: &HookName, options: &RunHookOptions) -> Result<HookRun> {
    run_streaming(git, name, options, |_| {}).await
}

/// Like [`run`], and also gives the output line by line to `on_line` while the hook runs.
pub async fn run_streaming(
    git: &Git,
    name: &HookName,
    options: &RunHookOptions,
    mut on_line: impl FnMut(&str) + Send,
) -> Result<HookRun> {
    let mut cmd = git.write("hook").arg("run");
    if let Some(file) = &options.stdin_file {
        system::absolute(file.as_ref())?;
        cmd = cmd.arg(format!("--to-stdin={}", no_nul("the file", file)?));
    }
    cmd = cmd.arg(name);
    if !options.args.is_empty() {
        cmd = cmd.arg("--");
        for arg in &options.args {
            cmd = cmd.arg(no_nul("an argument", arg)?);
        }
    }
    let mut printed = String::new();
    let result = cmd
        .stream(b'\n', |event| {
            let line = match event {
                StreamEvent::Stdout(line) | StreamEvent::Stderr(line) => text::lossy(line),
            };
            if printed.len() < MAX_HOOK_OUTPUT {
                printed.push_str(&line);
                printed.push('\n');
            }
            on_line(&line);
            ControlFlow::Continue(())
        })
        .await;
    let exit_code = match result {
        Ok(output) => output.exit_code,
        Err(error) if !error.is(GitErrorKind::Cancelled) && error.exit_code.is_some() => {
            error.exit_code
        }
        Err(error) => return Err(error),
    };
    Ok(HookRun {
        exit_code,
        output: printed,
    })
}
