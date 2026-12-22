//! Submodules: repositories placed inside another one, at a recorded commit.
//!
//! Git's protections stay in place: a submodule cannot be fetched with a transport that
//! `protocol.<name>.allow` reserves to addresses typed by the user (such as `file`), and `.gitmodules`
//! cannot declare commands. Commands that change submodules run the hooks of the repositories
//! involved, and an `update = !command` if the **user's** `.git/config` has one.

use std::{
    collections::{BTreeMap, HashMap},
    ops::ControlFlow,
};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, Result},
    parse::split_once,
    path::{RepoPath, os_string_from_bytes},
    runner::{Cmd, Git, StreamEvent},
    text,
    validate::{BranchName, RemoteUrl, no_nul},
    worktree::{self, WorktreeContent},
};

const GITLINK: &[u8] = b"160000";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum SubmoduleState {
    /// Never initialised: the directory is empty.
    NotInitialized,
    /// Initialised, or cloned once, but not checked out (any more).
    NotCheckedOut,
    /// Checked out at the recorded commit.
    UpToDate,
    /// Checked out at another commit than the recorded one.
    DifferentCommit,
    /// The recorded commit is in conflict.
    Conflicted,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Submodule {
    /// From the root of the top repository, also for nested ones.
    pub path: RepoPath,
    /// `None` if `.gitmodules` does not describe it.
    pub name: Option<String>,
    /// As written in `.gitmodules`, possibly relative.
    pub url: Option<String>,
    /// The address the repository actually uses, once initialised.
    pub configured_url: Option<String>,
    /// The branch `update --remote` follows.
    pub branch: Option<String>,
    /// The commit the index records. `None` while in conflict.
    pub recorded: Option<String>,
    pub checked_out: Option<String>,
    /// Commits checked out that the recorded one does not have. `None` if the two are the same, or
    /// if one of them is not here.
    pub ahead: Option<u32>,
    /// Commits of the recorded one that are not checked out.
    pub behind: Option<u32>,
    /// Commits that `update --remote` would bring, as of the last fetch. `None` if unknown.
    pub incoming: Option<u32>,
    pub state: SubmoduleState,
    pub has_modified_files: bool,
    pub has_untracked_files: bool,
    /// 0 for a direct submodule.
    pub depth: u32,
}

/// The submodules of the index, by path, with `recursive` those inside them too.
pub async fn list(git: &Git, recursive: bool) -> Result<Vec<Submodule>> {
    let mut found = Vec::new();
    collect(git, recursive, &[], 0, &mut found).await?;
    Ok(found)
}

async fn collect(
    git: &Git,
    recursive: bool,
    prefix: &[u8],
    depth: u32,
    found: &mut Vec<Submodule>,
) -> Result<()> {
    let index = git.read("ls-files").args(["-z", "--stage"]).run().await?;
    // By path, the recorded commit, or `None` for a conflict.
    let mut links: BTreeMap<Vec<u8>, Option<String>> = BTreeMap::new();
    for entry in index.nul_fields() {
        // `<mode> <id> <stage>\t<path>`
        if !entry.starts_with(GITLINK) {
            continue;
        }
        let (info, path) = split_once(entry, b'\t')
            .ok_or_else(|| GitError::parse("the index", entry.escape_ascii()))?;
        let info = text::lossy(info);
        let mut words = info.split(' ').skip(1);
        let (oid, stage) = (words.next(), words.next());
        let oid = oid.filter(|_| stage == Some("0")).map(str::to_owned);
        links.insert(path.to_vec(), oid);
    }
    if links.is_empty() {
        return Ok(());
    }

    let declared = declarations(git).await?;
    let local = config(
        git.read("config")
            .args(["-z", "--get-regexp", "^submodule\\."]),
    )
    .await?;

    for (path, recorded) in links {
        let full_path = RepoPath::from_git([prefix, &path].concat());
        let directory = git.cwd().join(os_string_from_bytes(path.clone())?);
        let declaration = declared.get(&path);
        let name = declaration.map(|declaration| declaration.name.clone());
        let setting = |key: &str| {
            let name = name.as_deref()?;
            local.get(&format!("submodule.{name}.{key}")).cloned()
        };
        let configured_url = setting("url");
        // A link would lead git into an unrelated directory.
        let is_checked_out = !directory.is_symlink() && directory.join(".git").exists();
        let mut submodule = Submodule {
            path: full_path.clone(),
            url: declaration.and_then(|declaration| declaration.url.clone()),
            branch: setting("branch")
                .or_else(|| declaration.and_then(|declaration| declaration.branch.clone())),
            name: name.clone(),
            recorded,
            checked_out: None,
            ahead: None,
            behind: None,
            incoming: None,
            state: SubmoduleState::NotInitialized,
            has_modified_files: false,
            has_untracked_files: false,
            depth,
            configured_url,
        };
        if is_checked_out {
            let inside = git.at(&directory);
            let head = inside
                .read("rev-parse")
                .args(["--verify", "--quiet", "HEAD"])
                .ok_codes(&[0, 1])
                .run()
                .await?;
            submodule.checked_out = head.success().then(|| head.text());
            compare(&inside, &mut submodule).await?;
            let status = inside
                .read("status")
                .args([
                    "--porcelain",
                    "-z",
                    "--untracked-files=normal",
                    "--ignore-submodules=none",
                ])
                .run()
                .await?;
            let mut records = status.nul_fields();
            while let Some(record) = records.next() {
                if record.starts_with(b"??") {
                    submodule.has_untracked_files = true;
                } else {
                    submodule.has_modified_files = true;
                    // A rename is followed by the original path.
                    if record
                        .iter()
                        .take(2)
                        .any(|byte| matches!(byte, b'R' | b'C'))
                    {
                        records.next();
                    }
                }
            }
        }
        submodule.state = match (&submodule.recorded, &submodule.checked_out) {
            (None, _) => SubmoduleState::Conflicted,
            (recorded, checked_out) if recorded == checked_out => SubmoduleState::UpToDate,
            (_, Some(_)) => SubmoduleState::DifferentCommit,
            _ if submodule.configured_url.is_some() || setting("active").is_some() => {
                SubmoduleState::NotCheckedOut
            }
            _ => SubmoduleState::NotInitialized,
        };
        found.push(submodule);
        if recursive && is_checked_out {
            let prefix = [full_path.as_bytes(), b"/"].concat();
            Box::pin(collect(
                &git.at(&directory),
                true,
                &prefix,
                depth + 1,
                found,
            ))
            .await?;
        }
    }
    Ok(())
}

/// Tells how far the commit checked out is from the recorded one and from the branch followed.
async fn compare(inside: &Git, submodule: &mut Submodule) -> Result<()> {
    if submodule.checked_out.is_none() {
        return Ok(());
    }
    let count = async |range: String| -> Result<Option<(u32, u32)>> {
        let output = inside
            .read("rev-list")
            .args(["--left-right", "--count"])
            .rev(range)
            // 128: one of the commits was not fetched, or there is no such branch.
            .ok_codes(&[0, 128])
            .run()
            .await?;
        let text = output.text();
        let mut words = text.split_whitespace().map(str::parse);
        Ok(match (output.success(), words.next(), words.next()) {
            (true, Some(Ok(left)), Some(Ok(right))) => Some((left, right)),
            _ => None,
        })
    };
    if let Some(recorded) = &submodule.recorded
        && submodule.recorded != submodule.checked_out
        && let Some((behind, ahead)) = count(format!("{recorded}...HEAD")).await?
    {
        submodule.ahead = Some(ahead);
        submodule.behind = Some(behind);
    }
    // "." is the name of the branch of the repository around it.
    let followed = submodule.branch.as_deref().unwrap_or("HEAD");
    if followed != "." {
        let range = format!("HEAD...refs/remotes/origin/{followed}");
        submodule.incoming = count(range).await?.map(|(_, incoming)| incoming);
    }
    Ok(())
}

/// What [`deinit`] and [`remove`] would delete in a submodule and in those inside it: the files that no
/// commit has, by their path from the top repository. Without `force` they refuse for the changed and
/// the untracked ones, but **delete the ignored ones**. The commits stay in the repository around it,
/// though nothing leads to those of `only_here` any more.
pub async fn content(git: &Git, path: &RepoPath) -> Result<WorktreeContent> {
    let mut content = WorktreeContent::default();
    for submodule in list(git, true).await? {
        let inside = submodule.path.as_bytes().strip_prefix(path.as_bytes());
        // Without a commit checked out, git would read the repository around it instead.
        if submodule.checked_out.is_none()
            || !inside.is_some_and(|rest| rest.is_empty() || rest.starts_with(b"/"))
        {
            continue;
        }
        let directory = &submodule.path;
        let files = worktree::files_of(&git.at(directory.under(git.cwd())?)).await?;
        content.only_here += files.only_here;
        let from_top = |file: RepoPath| {
            RepoPath::from_git([directory.as_bytes(), b"/", file.as_bytes()].concat())
        };
        content
            .changed
            .extend(files.changed.into_iter().map(from_top));
        content
            .untracked
            .extend(files.untracked.into_iter().map(from_top));
        content
            .ignored
            .extend(files.ignored.into_iter().map(from_top));
    }
    Ok(content)
}

struct Declaration {
    name: String,
    url: Option<String>,
    branch: Option<String>,
}

/// What `.gitmodules` says, by path. Read without following includes.
async fn declarations(git: &Git) -> Result<HashMap<Vec<u8>, Declaration>> {
    if !git.cwd().join(".gitmodules").is_file() {
        return Ok(HashMap::new());
    }
    let settings = config(
        git.read("config")
            .args(["-z", "--file", ".gitmodules", "--list"]),
    )
    .await?;
    let mut found = HashMap::new();
    for (key, path) in &settings {
        let Some(name) = key
            .strip_prefix("submodule.")
            .and_then(|key| key.strip_suffix(".path"))
        else {
            continue;
        };
        let value = |key: &str| settings.get(&format!("submodule.{name}.{key}")).cloned();
        found.insert(
            text::unescape(path)?,
            Declaration {
                name: name.to_owned(),
                url: value("url"),
                branch: value("branch"),
            },
        );
    }
    Ok(found)
}

async fn config(cmd: Cmd) -> Result<HashMap<String, String>> {
    // 1: no variable matches.
    let output = cmd.ok_codes(&[0, 1]).run().await?;
    Ok(output
        .nul_fields()
        .filter_map(|record| split_once(record, b'\n'))
        .map(|(key, value)| (text::escape(key), text::escape(value)))
        .collect())
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct AddSubmoduleOptions {
    pub branch: Option<BranchName>,
    /// The path by default.
    pub name: Option<String>,
    /// Clones only this many commits.
    pub depth: Option<u32>,
    /// Even if the path is ignored, or a repository of that name was cloned before.
    #[ts(as = "Option<_>", optional)]
    pub force: bool,
}

/// Clones a repository as a submodule and stages it. The directory is named after the address if
/// `path` is not given.
pub async fn add(
    git: &Git,
    url: &RemoteUrl,
    path: Option<&RepoPath>,
    options: &AddSubmoduleOptions,
) -> Result<()> {
    let mut cmd = git
        .write("submodule")
        .args(["add", "--progress"])
        .opt("--depth=", options.depth)
        .arg_if(options.force, "--force")
        .implicit_progress();
    // `--branch=<name>` is not understood before git 2.49.
    if let Some(branch) = &options.branch {
        cmd = cmd.arg("--branch").arg(branch);
    }
    if let Some(name) = &options.name {
        cmd = cmd.arg("--name").arg(no_nul("the name", name)?);
    }
    cmd = cmd.arg("--").arg(url);
    if let Some(path) = path {
        cmd = cmd.arg(path.to_os_string()?);
    }
    cmd.run().await?;
    Ok(())
}

/// Copies the addresses of `.gitmodules` to the configuration. All submodules if `paths` is empty.
pub async fn init(git: &Git, paths: &[RepoPath]) -> Result<()> {
    git.write("submodule")
        .arg("init")
        .paths(paths)
        .run()
        .await?;
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum SubmoduleUpdateMode {
    Checkout,
    Merge,
    Rebase,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct UpdateSubmoduleOptions {
    #[ts(as = "Option<_>", optional)]
    pub init: bool,
    #[ts(as = "Option<_>", optional)]
    pub recursive: bool,
    /// Takes the latest commit of the tracked branch instead of the recorded one.
    #[ts(as = "Option<_>", optional)]
    pub remote: bool,
    /// The configured one (checkout by default) if not given.
    pub mode: Option<SubmoduleUpdateMode>,
    /// Discards the changes of the submodules. **Destructive**.
    #[ts(as = "Option<_>", optional)]
    pub force: bool,
    #[ts(as = "Option<_>", optional)]
    pub no_fetch: bool,
    pub depth: Option<u32>,
    #[ts(as = "Option<_>", optional)]
    pub single_branch: bool,
    /// Number of submodules fetched at the same time.
    pub jobs: Option<u32>,
}

/// Clones and checks out submodules (all if `paths` is empty).
///
/// **Destructive** with `force`, in the submodules: take the restore points there.
pub async fn update(git: &Git, paths: &[RepoPath], options: &UpdateSubmoduleOptions) -> Result<()> {
    let cmd = git
        .write("submodule")
        .args(["update", "--progress"])
        .arg_if(options.init, "--init")
        .arg_if(options.recursive, "--recursive")
        .arg_if(options.remote, "--remote")
        .args(options.mode.map(|mode| match mode {
            SubmoduleUpdateMode::Checkout => "--checkout",
            SubmoduleUpdateMode::Merge => "--merge",
            SubmoduleUpdateMode::Rebase => "--rebase",
        }))
        .arg_if(options.force, "--force")
        .arg_if(options.no_fetch, "--no-fetch")
        .opt("--depth=", options.depth)
        .arg_if(options.single_branch, "--single-branch")
        .opt("--jobs=", options.jobs)
        .implicit_progress();
    cmd.paths(paths).run().await?;
    Ok(())
}

/// Updates the addresses of the configuration after they changed in `.gitmodules`.
pub async fn sync(git: &Git, paths: &[RepoPath], recursive: bool) -> Result<()> {
    let cmd = git
        .write("submodule")
        .arg("sync")
        .arg_if(recursive, "--recursive");
    cmd.paths(paths).run().await?;
    Ok(())
}

/// Empties the directories of submodules and forgets their configuration. An empty `paths` does
/// nothing unless `all` is set.
///
/// **Destructive** with `force`: changes and untracked files of the submodules are lost.
pub async fn deinit(git: &Git, paths: &[RepoPath], force: bool, all: bool) -> Result<()> {
    if paths.is_empty() && !all {
        return Ok(());
    }
    let cmd = git
        .write("submodule")
        .arg("deinit")
        .arg_if(force, "--force")
        .arg_if(paths.is_empty(), "--all");
    cmd.paths(paths).run().await?;
    Ok(())
}

/// Removes a submodule from the repository: deinitialises it, then stages the removal. Its
/// repository stays in `.git/modules`, so earlier commits can still check it out.
///
/// **Destructive** with `force`.
pub async fn remove(git: &Git, path: &RepoPath, force: bool) -> Result<()> {
    deinit(git, std::slice::from_ref(path), force, false).await?;
    git.write("rm")
        .arg("--quiet")
        .arg_if(force, "--force")
        .paths([path])
        .run()
        .await?;
    Ok(())
}

/// Sets, or removes, the branch that `update --remote` follows, in `.gitmodules`.
pub async fn set_branch(git: &Git, path: &RepoPath, branch: Option<&BranchName>) -> Result<()> {
    let cmd = git.write("submodule").arg("set-branch");
    let cmd = match branch {
        Some(branch) => cmd.arg("--branch").arg(branch),
        None => cmd.arg("--default"),
    };
    cmd.arg("--").arg(path.to_os_string()?).run().await?;
    Ok(())
}

/// Changes the address in `.gitmodules` and in the configuration.
pub async fn set_url(git: &Git, path: &RepoPath, url: &RemoteUrl) -> Result<()> {
    git.write("submodule")
        .args(["set-url", "--"])
        .arg(path.to_os_string()?)
        .arg(url)
        .run()
        .await?;
    Ok(())
}

/// Fetches in every checked out submodule. Keeps the restrictions on transports that git applies to
/// submodules, whose addresses come from the repository.
pub async fn fetch(git: &Git, recursive: bool) -> Result<()> {
    for submodule in list(git, recursive).await? {
        if submodule.checked_out.is_none() {
            continue;
        }
        git.at(submodule.path.under(git.cwd())?)
            .write("fetch")
            .progress()
            .env("GIT_PROTOCOL_FROM_USER", "0")
            .run()
            .await?;
    }
    Ok(())
}

/// Runs a command in every checked out submodule and returns its output, also given line by line to
/// `on_line` while it runs.
///
/// **Runs a user command**: `command` goes to a shell (`sh`, from Git for Windows on Windows), with
/// the rights of the application. It must be what the user typed, never anything read from the
/// repository. It inherits the environment of the runner (`LC_ALL=C.UTF-8`, no editor, no colour).
/// What it changes is unknown: treat it as **destructive**.
pub async fn foreach(
    git: &Git,
    command: &str,
    recursive: bool,
    mut on_line: impl FnMut(&str) + Send,
) -> Result<String> {
    let command = no_nul("the command", command)?;
    // `foreach` accepts no `--`: a leading dash would be read as one of its options.
    if command.trim().is_empty() || command.starts_with('-') {
        return Err(GitError::invalid("the command is empty or starts with '-'"));
    }
    let mut output = String::new();
    git.write("submodule")
        .arg("foreach")
        .arg_if(recursive, "--recursive")
        .arg(command)
        .stream(b'\n', |event| {
            let (StreamEvent::Stdout(line) | StreamEvent::Stderr(line)) = event;
            let line = text::lossy(line);
            on_line(&line);
            if output.len() < 1024 * 1024 {
                output.push_str(&line);
                output.push('\n');
            }
            ControlFlow::Continue(())
        })
        .await?;
    Ok(output)
}
