//! Keeping a repository healthy and fast: cleanup, repacking, integrity checks, statistics, and
//! reports.
//!
//! Restore points (`refs/jsi-git/`) are ordinary refs, so none of the cleanups here removes what
//! they reach.
//!
//! **Destructive**: [`gc`], [`repack`] and [`prune`] delete unreachable objects, which is what
//! makes a lost commit unrecoverable. Restore points do not protect what they do not reach.
//!
//! **Changes the system of the user**: [`start_schedule`] and [`scalar_register`] install timers or
//! a crontab; [`stop_schedule`] removes them for every repository. [`register`], [`unregister`] and
//! the `scalar` functions write the global configuration.
//!
//! **Runs programs**: `gc` and `maintenance` run the `pre-auto-gc` hook and `gc.recentObjectsHook`,
//! and `prefetch` tasks contact the remotes.

use std::{
    collections::{HashMap, HashSet},
    ops::ControlFlow,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, GitErrorKind, Result},
    path::RepoPath,
    runner::{Cmd, Git, StreamEvent},
    system, text,
    validate::no_nul,
};

/// Unreachable objects older than this are removed: `now`, `never`, `2.weeks.ago`, a date.
fn expiry(value: &str) -> Result<&str> {
    no_nul("the expiry", value)
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct GcOptions {
    /// Much slower, smaller result.
    #[ts(as = "Option<_>", optional)]
    pub aggressive: bool,
    /// Only if git thinks it is worth it.
    #[ts(as = "Option<_>", optional)]
    pub auto: bool,
    /// Expiry of unreachable objects: `now`, `never`, a date. `gc.pruneExpire` if not given.
    pub prune: Option<String>,
    #[ts(as = "Option<_>", optional)]
    pub keep_largest_pack: bool,
    /// Does not forget the past positions of the refs, which git otherwise does after 90 days, or
    /// 30 for commits that nothing else leads to.
    #[ts(as = "Option<_>", optional)]
    pub keep_reflogs: bool,
}

impl GcOptions {
    /// Whether nothing that could still be recovered is lost.
    pub fn keeps_everything(&self) -> bool {
        self.keep_reflogs && self.prune.as_deref() == Some("never")
    }
}

/// **Destructive**, unless [`GcOptions::keeps_everything`]. Cancellable, with progress.
pub async fn gc(git: &Git, options: &GcOptions) -> Result<()> {
    let mut cmd = git
        .write("gc")
        .implicit_progress()
        // Stay in the foreground, so that the end of the command is the end of the work.
        .config("gc.autoDetach", "false")
        .arg_if(options.aggressive, "--aggressive")
        .arg_if(options.auto, "--auto")
        .arg_if(options.keep_largest_pack, "--keep-largest-pack");
    if options.keep_reflogs {
        // With both, git leaves the reflogs alone, even those that have a rule of their own.
        cmd = cmd
            .config("gc.reflogExpire", "never")
            .config("gc.reflogExpireUnreachable", "never");
    }
    if let Some(prune) = &options.prune {
        cmd = cmd.arg(format!("--prune={}", expiry(prune)?));
    }
    cmd.run().await?;
    Ok(())
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct RepackOptions {
    /// Everything into one pack.
    #[ts(as = "Option<_>", optional)]
    pub all: bool,
    /// Deletes the packs that became redundant.
    #[ts(as = "Option<_>", optional)]
    pub delete_redundant: bool,
    /// With `all`, keeps unreachable objects loose instead of losing them with the old packs.
    #[ts(as = "Option<_>", optional)]
    pub keep_unreachable: bool,
    /// Computes the deltas again.
    #[ts(as = "Option<_>", optional)]
    pub recompute: bool,
    #[ts(as = "Option<_>", optional)]
    pub write_bitmap: bool,
}

/// **Destructive** with `all` and `delete_redundant`, unless `keep_unreachable`.
pub async fn repack(git: &Git, options: &RepackOptions) -> Result<()> {
    let all = match (options.all, options.keep_unreachable) {
        (true, true) => Some("-A"),
        (true, false) => Some("-a"),
        (false, _) => None,
    };
    let cmd = git.write("repack").implicit_progress();
    let cmd = match all {
        Some(all) => cmd.arg(all),
        None => cmd,
    };
    cmd.arg_if(options.delete_redundant, "-d")
        .arg_if(options.recompute, "-f")
        .arg_if(options.write_bitmap, "--write-bitmap-index")
        .run()
        .await?;
    Ok(())
}

/// Removes unreachable loose objects older than `expire`, all of them if not given. With
/// `dry_run`, removes nothing. Returns the objects. **Destructive** otherwise.
pub async fn prune(git: &Git, expire: Option<&str>, dry_run: bool) -> Result<Vec<String>> {
    let mut cmd = git
        .write("prune")
        .arg("--verbose")
        .arg_if(dry_run, "--dry-run");
    if let Some(expire) = expire {
        cmd = cmd.arg(format!("--expire={}", expiry(expire)?));
    }
    let output = cmd.run().await?;
    Ok(output
        .text()
        .lines()
        .filter_map(|line| line.split_whitespace().next())
        .map(str::to_owned)
        .collect())
}

/// Puts loose refs in one file.
pub async fn pack_refs(git: &Git) -> Result<()> {
    git.write("pack-refs")
        .args(["--all", "--prune"])
        .run()
        .await?;
    Ok(())
}

/// Speeds up history walks, and with `changed_paths` the history of a file.
pub async fn write_commit_graph(git: &Git, changed_paths: bool) -> Result<()> {
    git.write("commit-graph")
        .args(["write", "--reachable"])
        .arg_if(changed_paths, "--changed-paths")
        .run()
        .await?;
    Ok(())
}

pub async fn verify_commit_graph(git: &Git) -> Result<()> {
    git.read("commit-graph").arg("verify").run().await?;
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MultiPackIndexAction {
    Write,
    Verify,
    /// Deletes the packs no object is read from.
    Expire,
    /// Combines small packs.
    Repack,
}

pub async fn multi_pack_index(git: &Git, action: MultiPackIndexAction) -> Result<()> {
    let action = match action {
        MultiPackIndexAction::Write => "write",
        MultiPackIndexAction::Verify => "verify",
        MultiPackIndexAction::Expire => "expire",
        MultiPackIndexAction::Repack => "repack",
    };
    git.write("multi-pack-index").arg(action).run().await?;
    Ok(())
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct FsckOptions {
    /// Lists every unreachable object, not only the dangling tips.
    #[ts(as = "Option<_>", optional)]
    pub unreachable: bool,
    /// Does not consider reflogs, so that what only they keep is listed.
    #[ts(as = "Option<_>", optional)]
    pub no_reflogs: bool,
    /// Skips the check of the content of objects, which is much faster.
    #[ts(as = "Option<_>", optional)]
    pub connectivity_only: bool,
    #[ts(as = "Option<_>", optional)]
    pub strict: bool,
    /// Writes dangling objects in `.git/lost-found`.
    #[ts(as = "Option<_>", optional)]
    pub lost_found: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum FsckIssue {
    /// Not reachable, and nothing refers to it.
    Dangling,
    Unreachable,
    /// Referred to, but not there.
    Missing,
    BrokenLink,
    Error,
    Warning,
    /// Anything else git says.
    Notice,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FsckFinding {
    pub issue: FsckIssue,
    /// `commit`, `tree`, `blob`, `tag`, when known.
    pub object_kind: Option<String>,
    pub oid: Option<String>,
    /// The line of git, or both lines of a broken link.
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FsckReport {
    /// Whether no corruption was found. Dangling objects are normal.
    pub is_healthy: bool,
    pub findings: Vec<FsckFinding>,
}

/// Checks the integrity of the repository. Cancellable.
pub async fn fsck(git: &Git, options: &FsckOptions) -> Result<FsckReport> {
    let cmd = if options.lost_found {
        git.write("fsck").arg("--lost-found")
    } else {
        git.read("fsck")
    };
    let output = cmd
        .arg("--full")
        .arg("--no-progress")
        .arg_if(options.unreachable, "--unreachable")
        .arg_if(options.no_reflogs, "--no-reflogs")
        .arg_if(options.connectivity_only, "--connectivity-only")
        .arg_if(options.strict, "--strict")
        .output()
        .await?;
    // A bit per kind of problem. 128 is a failure to check at all.
    let Some(code) = output.exit_code.filter(|code| *code < 128) else {
        return Err(GitError::from_exit(
            "fsck",
            "git fsck".to_owned(),
            output.exit_code,
            "",
            &output.stderr,
        ));
    };
    let mut findings = parse_fsck(&text::lossy(&output.stdout));
    findings.extend(parse_fsck(&output.stderr));
    Ok(FsckReport {
        is_healthy: code == 0,
        findings,
    })
}

fn is_oid(word: &str) -> bool {
    matches!(word.len(), 40 | 64) && word.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn parse_fsck(output: &str) -> Vec<FsckFinding> {
    let mut findings: Vec<FsckFinding> = Vec::new();
    for line in output.lines().filter(|line| !line.trim().is_empty()) {
        // The second line of a broken link.
        if line.starts_with(' ')
            && let Some(last) = findings.last_mut()
        {
            last.message.push('\n');
            last.message.push_str(line.trim());
            continue;
        }
        let words: Vec<&str> = line.split_whitespace().collect();
        let issue = match words[0] {
            "dangling" => FsckIssue::Dangling,
            "unreachable" => FsckIssue::Unreachable,
            "missing" => FsckIssue::Missing,
            "broken" => FsckIssue::BrokenLink,
            "error" | "error:" | "fatal:" => FsckIssue::Error,
            "warning" | "warning:" => FsckIssue::Warning,
            _ => FsckIssue::Notice,
        };
        let oid = words
            .iter()
            .map(|word| word.trim_end_matches(':'))
            .find(|word| is_oid(word))
            .map(str::to_owned);
        let object_kind = words
            .iter()
            .find(|word| matches!(**word, "commit" | "tree" | "blob" | "tag"))
            .map(|word| (*word).to_owned());
        findings.push(FsckFinding {
            issue,
            object_kind,
            oid,
            message: line.trim().to_owned(),
        });
    }
    findings
}

/// Sizes are in KiB, as git reports them.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ObjectCounts {
    pub loose: u64,
    pub loose_size_kib: u64,
    pub in_pack: u64,
    pub packs: u64,
    pub pack_size_kib: u64,
    /// Loose objects that are also in a pack.
    pub prune_packable: u64,
    pub garbage: u64,
    pub garbage_size_kib: u64,
}

pub async fn count_objects(git: &Git) -> Result<ObjectCounts> {
    let output = git.read("count-objects").arg("--verbose").run().await?;
    let mut counts = ObjectCounts::default();
    for line in output.text().lines() {
        let Some((name, value)) = line.split_once(": ") else {
            continue;
        };
        let field = match name {
            "count" => &mut counts.loose,
            "size" => &mut counts.loose_size_kib,
            "in-pack" => &mut counts.in_pack,
            "packs" => &mut counts.packs,
            "size-pack" => &mut counts.pack_size_kib,
            "prune-packable" => &mut counts.prune_packable,
            "garbage" => &mut counts.garbage,
            "size-garbage" => &mut counts.garbage_size_kib,
            _ => continue,
        };
        *field = value
            .parse()
            .map_err(|_| GitError::parse("the object counts", line))?;
    }
    Ok(counts)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LargeObject {
    pub oid: String,
    /// Uncompressed, in bytes.
    pub size: u64,
    /// What it takes in the repository, in bytes.
    pub disk_size: u64,
    /// Every name it had in history. Empty if only a tag or a tree holds it.
    pub paths: Vec<RepoPath>,
}

/// The largest files of the history of all refs, restore points aside, largest first.
pub async fn largest_objects(git: &Git, count: usize) -> Result<Vec<LargeObject>> {
    const ALL: [&str; 2] = ["--exclude=refs/jsi-git/*", "--all"];
    let objects = git
        .read("rev-list")
        .arg("--objects")
        .args(ALL)
        .run()
        .await?;
    // `<id> <path>`: paths are cut at a line break there, so only the ids are used.
    let mut ids = Vec::new();
    for line in objects.stdout.split(|byte| *byte == b'\n') {
        if let Some(id) = line.split(|byte| *byte == b' ').next()
            && !id.is_empty()
        {
            ids.extend_from_slice(id);
            ids.push(b'\n');
        }
    }
    let sizes = git
        .read("cat-file")
        .arg("--batch-check=%(objectname) %(objecttype) %(objectsize) %(objectsize:disk)")
        .stdin(ids)
        .run()
        .await?;
    let mut blobs = Vec::new();
    for line in sizes.text().lines() {
        let words: Vec<&str> = line.split(' ').collect();
        let [oid, "blob", size, disk] = words[..] else {
            continue;
        };
        let number = |word: &str| {
            word.parse::<u64>()
                .map_err(|_| GitError::parse("the object sizes", line))
        };
        blobs.push(LargeObject {
            oid: oid.to_owned(),
            size: number(size)?,
            disk_size: number(disk)?,
            paths: Vec::new(),
        });
    }
    blobs.sort_by(|a, b| b.size.cmp(&a.size).then_with(|| a.oid.cmp(&b.oid)));
    blobs.truncate(count);
    if blobs.is_empty() {
        return Ok(blobs);
    }

    let mut paths = find_paths(git, &ALL, blobs.iter().map(|blob| blob.oid.clone())).await?;
    for blob in &mut blobs {
        blob.paths = paths.remove(&blob.oid).unwrap_or_default();
    }
    Ok(blobs)
}

async fn find_paths(
    git: &Git,
    refs: &[&str],
    wanted: impl Iterator<Item = String>,
) -> Result<HashMap<String, Vec<RepoPath>>> {
    let wanted: HashSet<String> = wanted.collect();
    let mut found: HashMap<String, Vec<RepoPath>> = HashMap::new();
    let mut current: Option<String> = None;
    git.read("log")
        .args([
            "--raw",
            "-z",
            "--no-abbrev",
            "--no-renames",
            "--root",
            "--diff-merges=first-parent",
            "--format=",
        ])
        .args(refs)
        .stream(0, |event| {
            if let StreamEvent::Stdout(record) = event {
                // `:<mode> <mode> <old id> <new id> <status>` then the path.
                let record = record.strip_prefix(b"\n").unwrap_or(record);
                if let Some(path) = current.take() {
                    let paths = found.entry(path).or_default();
                    let path = RepoPath::from_git(record);
                    if !paths.contains(&path) {
                        paths.push(path);
                    }
                } else if record.first() == Some(&b':') {
                    current = text::lossy(record)
                        .split(' ')
                        .nth(3)
                        .filter(|id| wanted.contains(*id))
                        .map(str::to_owned);
                    if current.is_none() {
                        // Consume the path that follows.
                        current = Some(String::new());
                    }
                }
            }
            ControlFlow::Continue(())
        })
        .await?;
    found.remove("");
    Ok(found)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MaintenanceTask {
    CommitGraph,
    Prefetch,
    Gc,
    LooseObjects,
    IncrementalRepack,
    PackRefs,
}

impl MaintenanceTask {
    fn as_str(self) -> &'static str {
        match self {
            Self::CommitGraph => "commit-graph",
            Self::Prefetch => "prefetch",
            Self::Gc => "gc",
            Self::LooseObjects => "loose-objects",
            Self::IncrementalRepack => "incremental-repack",
            Self::PackRefs => "pack-refs",
        }
    }
}

/// Runs maintenance now: the given tasks, or the configured ones. **Destructive** with `Gc`.
pub async fn run_maintenance(git: &Git, tasks: &[MaintenanceTask], auto: bool) -> Result<()> {
    let mut cmd = git
        .write("maintenance")
        .arg("run")
        .config("maintenance.autoDetach", "false")
        .arg_if(auto, "--auto");
    for task in tasks {
        cmd = cmd.arg(format!("--task={}", task.as_str()));
    }
    cmd.run().await?;
    Ok(())
}

/// What runs the scheduled maintenance.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MaintenanceScheduler {
    /// What suits the system.
    #[default]
    Auto,
    Crontab,
    SystemdTimer,
    /// Windows.
    Schtasks,
    /// macOS.
    Launchctl,
}

/// Registers the repository and installs the scheduled maintenance of the user. **Changes the
/// system of the user.**
pub async fn start_schedule(git: &Git, scheduler: MaintenanceScheduler) -> Result<()> {
    let scheduler = match scheduler {
        MaintenanceScheduler::Auto => "auto",
        MaintenanceScheduler::Crontab => "crontab",
        MaintenanceScheduler::SystemdTimer => "systemd-timer",
        MaintenanceScheduler::Schtasks => "schtasks",
        MaintenanceScheduler::Launchctl => "launchctl",
    };
    git.write("maintenance")
        .arg("start")
        .arg(format!("--scheduler={scheduler}"))
        .run()
        .await?;
    Ok(())
}

/// Removes the scheduled maintenance, for all repositories. **Changes the system of the user.**
pub async fn stop_schedule(git: &Git) -> Result<()> {
    git.write("maintenance").arg("stop").run().await?;
    Ok(())
}

/// Adds the repository to those the schedule maintains, in the global configuration.
pub async fn register(git: &Git) -> Result<()> {
    git.write("maintenance").arg("register").run().await?;
    Ok(())
}

pub async fn unregister(git: &Git) -> Result<()> {
    git.write("maintenance")
        .args(["unregister", "--force"])
        .run()
        .await?;
    Ok(())
}

/// The repositories the schedule maintains.
pub async fn registered(git: &Git) -> Result<Vec<String>> {
    global_list(git, "maintenance.repo").await
}

async fn global_list(git: &Git, key: &str) -> Result<Vec<String>> {
    let output = git
        .read("config")
        .args(["--global", "--null", "--get-all", key])
        .ok_codes(&[0, 1])
        .run()
        .await?;
    Ok(output.nul_fields().map(text::lossy).collect())
}

/// The accelerations of `git status` on large worktrees.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StatusAcceleration {
    /// The built-in file system monitor is not available on every platform and file system.
    pub fsmonitor_supported: bool,
    pub fsmonitor_running: bool,
    /// `core.fsmonitor`: a boolean, or the path of a hook, which is a program git runs.
    pub fsmonitor: Option<String>,
    pub untracked_cache: Option<String>,
}

async fn config_value(git: &Git, key: &str) -> Result<Option<String>> {
    let output = git
        .read("config")
        .args(["--null", "--get", key])
        .ok_codes(&[0, 1])
        .run()
        .await?;
    Ok(output.nul_fields().next().map(text::lossy))
}

pub async fn status_acceleration(git: &Git) -> Result<StatusAcceleration> {
    let daemon = git.read("fsmonitor--daemon").arg("status").output().await?;
    Ok(StatusAcceleration {
        fsmonitor_supported: matches!(daemon.exit_code, Some(0 | 1)),
        fsmonitor_running: daemon.success(),
        fsmonitor: config_value(git, "core.fsmonitor").await?,
        untracked_cache: config_value(git, "core.untrackedCache").await?,
    })
}

async fn set_local(git: &Git, key: &str, enabled: bool) -> Result<()> {
    git.write("config")
        .args(["--local", "--replace-all", key, &enabled.to_string()])
        .run()
        .await?;
    Ok(())
}

/// Turns the built-in file system monitor on or off for this repository. It never sets a hook.
pub async fn set_fsmonitor(git: &Git, enabled: bool) -> Result<()> {
    let status = status_acceleration(git).await?;
    if enabled && !status.fsmonitor_supported {
        return Err(GitError::new(
            GitErrorKind::Unsupported,
            "the file system monitor of git is not available here",
        ));
    }
    set_local(git, "core.fsmonitor", enabled).await?;
    if !enabled && status.fsmonitor_running {
        git.write("fsmonitor--daemon").arg("stop").run().await?;
    }
    Ok(())
}

pub async fn set_untracked_cache(git: &Git, enabled: bool) -> Result<()> {
    set_local(git, "core.untrackedCache", enabled).await?;
    git.write("update-index")
        .arg(if enabled {
            "--untracked-cache"
        } else {
            "--no-untracked-cache"
        })
        .run()
        .await?;
    Ok(())
}

/// `scalar` is a program of its own, installed among those of git rather than as a subcommand. A
/// shell alias finds it there.
fn scalar(git: &Git) -> Cmd {
    git.write("jsi-scalar")
        .config("alias.jsi-scalar", "!scalar")
}

async fn require_scalar(git: &Git) -> Result<()> {
    if scalar(git).arg("version").output().await?.success() {
        return Ok(());
    }
    Err(GitError::new(
        GitErrorKind::Unsupported,
        "scalar is not installed",
    ))
}

/// The enlistments registered with scalar.
pub async fn scalar_list(git: &Git) -> Result<Vec<String>> {
    global_list(git, "scalar.repo").await
}

/// Applies scalar's settings for large repositories, and unless told not to, installs the
/// scheduled maintenance. **Changes the global configuration, and the system of the user.**
pub async fn scalar_register(git: &Git, maintenance: bool) -> Result<()> {
    require_scalar(git).await?;
    scalar(git)
        .arg("register")
        .arg_if(!maintenance, "--no-maintenance")
        .run()
        .await?;
    Ok(())
}

pub async fn scalar_unregister(git: &Git) -> Result<()> {
    require_scalar(git).await?;
    scalar(git).arg("unregister").run().await?;
    Ok(())
}

/// Applies the recommended settings again, after an upgrade of git.
pub async fn scalar_reconfigure(git: &Git) -> Result<()> {
    require_scalar(git).await?;
    scalar(git).arg("reconfigure").run().await?;
    Ok(())
}

fn suffix() -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_millis());
    format!("jsi-{now}")
}

/// Writes a zip of statistics about the repository in `directory`, and returns its path. With
/// `include_repository`, it also holds `.git` contents: configuration and history, so possibly
/// secrets. Tell the user before they share it.
pub async fn diagnose(git: &Git, directory: &Path, include_repository: bool) -> Result<String> {
    system::absolute(directory)?;
    let suffix = suffix();
    let mode = if include_repository { "all" } else { "stats" };
    git.write("diagnose")
        .arg("--output-directory")
        .arg(directory)
        .arg(format!("--suffix={suffix}"))
        .arg(format!("--mode={mode}"))
        .run()
        .await?;
    let file = directory.join(format!("git-diagnostics-{suffix}.zip"));
    Ok(file.to_string_lossy().into_owned())
}

/// Writes a bug report template in `directory`, and returns its path. No editor is opened.
pub async fn bugreport(git: &Git, directory: &Path) -> Result<String> {
    system::absolute(directory)?;
    let suffix = suffix();
    git.write("bugreport")
        .arg("--output-directory")
        .arg(directory)
        .arg(format!("--suffix={suffix}"))
        .run()
        .await?;
    let file = directory.join(format!("git-bugreport-{suffix}.txt"));
    Ok(file.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fsck_lines() {
        let id = "a".repeat(40);
        let report = format!(
            "dangling commit {id}\nbroken link from    tree {id}\n              to    blob {id}\n\
             error in tag {id}: bad\nnotice: HEAD points to an unborn branch\n"
        );
        let findings = parse_fsck(&report);
        assert_eq!(findings.len(), 4);
        assert_eq!(findings[0].issue, FsckIssue::Dangling);
        assert_eq!(findings[0].oid.as_deref(), Some(id.as_str()));
        assert_eq!(findings[1].issue, FsckIssue::BrokenLink);
        assert!(findings[1].message.contains("\nto"));
        assert_eq!(findings[2].object_kind.as_deref(), Some("tag"));
        assert_eq!(findings[3].issue, FsckIssue::Notice);
    }
}
