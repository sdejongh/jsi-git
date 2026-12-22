//! Going back to the state of a restore point.

use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

use super::{
    UndoConflict, UndoId, UndoOutcome, UndoPreview,
    capture::{
        self, Captured, Content, HeadState, IndexEntries, IndexEntry, OperationState, Place, Scope,
        Stamp, Stash, Variable,
    },
    effects::{Change, Effects},
    new_entry,
    store::{self, Saved},
};
use crate::{
    error::{GitError, GitErrorKind, Result},
    path::{RepoPath, os_string_from_bytes},
    runner::Git,
};

/// Size of the contents read at once.
const BATCH_BYTES: u64 = 32 * 1024 * 1024;

/// Tells what [`undo`] would do, without changing anything.
pub async fn preview(git: &Git, id: &UndoId) -> Result<UndoPreview> {
    let place = Place::find(git).await?;
    let saved = store::load(&place, id).await?;
    let before_index = saved.index_entries(&place).await?;
    let current = capture_current(&place, &saved, false).await?;
    let plan = Plan::new(&place, &saved, &before_index, &current).await?;
    Ok(UndoPreview {
        entry: saved.entry,
        refs: plan.refs.keys().cloned().collect(),
        written: plan.written.keys().cloned().collect(),
        deleted: plan.deleted.into_iter().collect(),
        conflicts: plan.conflicts,
    })
}

/// Reverts what an operation changed.
///
/// If something it changed was changed again since, nothing is done and the conflicts are returned,
/// unless `force` is set. The current state is recorded first in both cases, so this can be undone.
pub async fn undo(git: &Git, id: &UndoId, force: bool) -> Result<UndoOutcome> {
    let place = Place::find(git).await?;
    let saved = store::load(&place, id).await?;
    if saved.state.scope.worktree && place.git_dir.join("index.lock").exists() {
        return Err(GitError::new(
            GitErrorKind::LockHeld,
            "another git process is changing this repository",
        ));
    }

    let before_index = saved.index_entries(&place).await?;
    // Compared with what is there just before writing, for the files modified in between.
    let stamps = Stamps::read(&place, &saved);
    let current = capture_current(&place, &saved, true).await?;
    let plan = Plan::new(&place, &saved, &before_index, &current).await?;
    if !plan.conflicts.is_empty() && !force {
        return Ok(UndoOutcome::ChangedSince {
            conflicts: plan.conflicts,
        });
    }
    if let Some(path) = &plan.obstacle {
        return Err(GitError::new(
            GitErrorKind::DirtyWorktree,
            format!(
                "'{}' is in the way: move it elsewhere, then try again",
                path.display()
            ),
        ));
    }

    let mut entry = new_entry(
        &current,
        "undo".to_owned(),
        Some(saved.entry.operation.clone()),
    );
    entry.reverts = Some(id.clone());
    store::save(&place, &entry, &current, None).await?;

    // From here on, the repository changes. If a step fails, the state of before is safe in `entry`.
    let git = git.with_cancel(tokio_util::sync::CancellationToken::new());
    let place = Place {
        git: place
            .git
            .with_cancel(tokio_util::sync::CancellationToken::new()),
        internal: place
            .internal
            .with_cancel(tokio_util::sync::CancellationToken::new()),
        ..place
    };
    if let Err(mut error) = apply(&place, &saved, &plan, &current, &stamps).await {
        // Records how far it went, or forgets it if nothing changed.
        let _ = super::finish(&git, &entry.id).await;
        error.message = format!("the undo did not complete: {}", error.message);
        return Err(error);
    }
    let redo = super::finish(&git, &entry.id)
        .await
        .unwrap_or(Some(entry.id));
    Ok(UndoOutcome::Done { redo })
}

/// The current state, with the same scope as a restore point.
async fn capture_current(place: &Place, saved: &Saved, write: bool) -> Result<Captured> {
    let state = &saved.state;
    let scope = Scope {
        // Everything that will be overwritten must be saved, whatever its size.
        max_bytes: u64::MAX,
        ..state.scope.clone()
    };
    // These may be ignored now. If so they are not in the way, but must be saved like the others.
    let mut also: BTreeSet<RepoPath> = state.files.keys().cloned().collect();
    also.extend(
        saved
            .effects
            .iter()
            .flat_map(|effects| effects.files.keys().cloned()),
    );
    capture::capture_with(place, &scope, &also, write).await
}

/// What must change to go back.
struct Plan {
    conflicts: Vec<UndoConflict>,
    head: Option<HeadState>,
    /// Current value, then the one to restore.
    refs: BTreeMap<String, (Option<String>, Option<String>)>,
    /// Current value, then the one to restore.
    config: BTreeMap<String, (Vec<Variable>, Vec<Variable>)>,
    stashes: Option<Vec<Stash>>,
    operation: Option<OperationState>,
    index: IndexPlan,
    written: BTreeMap<RepoPath, Content>,
    deleted: BTreeSet<RepoPath>,
    /// Something that would be lost, and that is not saved.
    obstacle: Option<RepoPath>,
}

enum IndexPlan {
    Keep,
    /// Put the file back.
    Whole,
    /// Restore these entries, and keep the others.
    Entries(BTreeMap<RepoPath, Vec<IndexEntry>>),
}

/// What to do with a value that the operation changed.
enum Step {
    /// It has its previous value again.
    Nothing,
    Restore,
    /// It was changed since.
    Conflict,
}

fn compare<T: PartialEq>(before: &T, after: &T, current: &T) -> Step {
    if current == before {
        Step::Nothing
    } else if current == after {
        Step::Restore
    } else {
        Step::Conflict
    }
}

/// Whether moving a branch from one commit to the other suits the worktrees that are on it.
async fn has_same_files(git: &Git, a: &str, b: &str) -> Result<bool> {
    let output = git
        .read("diff-tree")
        .arg("--quiet")
        .revs([a, b])
        .ok_codes(&[0, 1]) // 1: they differ
        .run()
        .await?;
    Ok(output.success())
}

impl Plan {
    async fn new(
        place: &Place,
        saved: &Saved,
        before_index: &IndexEntries,
        current: &Captured,
    ) -> Result<Self> {
        let state = &current.state;
        let mut conflicts = Vec::new();
        let unfinished;
        let effects = match &saved.effects {
            Some(effects) => effects,
            None => {
                conflicts.push(UndoConflict::Unfinished);
                unfinished = Effects::between(&saved.state, before_index, current);
                &unfinished
            }
        };
        // Whether to restore, once the conflict is noted.
        let mut needed = |step: Step, conflict: UndoConflict| match step {
            Step::Nothing => false,
            Step::Restore => true,
            Step::Conflict => {
                conflicts.push(conflict);
                true
            }
        };

        let mut plan = Self {
            conflicts: Vec::new(),
            head: None,
            refs: BTreeMap::new(),
            config: BTreeMap::new(),
            stashes: None,
            operation: None,
            index: IndexPlan::Keep,
            written: BTreeMap::new(),
            deleted: BTreeSet::new(),
            obstacle: None,
        };

        if let Some((before, after)) = &effects.head
            && needed(compare(before, after, &state.head), UndoConflict::Head)
        {
            plan.head = Some(before.clone());
        }
        for (name, (before, after)) in &effects.refs {
            let now = state.refs.get(name).cloned();
            let conflict = UndoConflict::Ref { name: name.clone() };
            if needed(compare(before, after, &now), conflict) {
                plan.refs.insert(name.clone(), (now, before.clone()));
            }
        }
        for (section, (before, after)) in &effects.config {
            let now = state.config.get(section).cloned().unwrap_or_default();
            // Not worth a conflict: the user's latest settings win.
            if matches!(compare(before, after, &now), Step::Restore) {
                plan.config.insert(section.clone(), (now, before.clone()));
            }
        }
        if let Some((before, after)) = &effects.stashes
            && let Some(now) = &state.stashes
            && needed(compare(before, after, now), UndoConflict::Stashes)
        {
            plan.stashes = Some(before.clone());
        }
        if let Some((before, after)) = &effects.operation
            && needed(
                compare(before, after, &state.operation),
                UndoConflict::OperationInProgress,
            )
        {
            plan.operation = Some(before.clone());
        }

        for (path, (before, after)) in &effects.files {
            let now = state.content(path, &current.index);
            let conflict = UndoConflict::File { path: path.clone() };
            let step = compare(before, after, &now);
            if before == &Content::Ignored || !needed(step, conflict) {
                continue;
            }
            match before {
                Content::Absent => {
                    // Never delete what is not in the restore point of the undo, nor a file that
                    // may have nothing to do with the operation.
                    let is_known = saved.effects.is_some() || current.index.contains_key(path);
                    let is_saved =
                        !matches!(now, Content::Absent | Content::Ignored | Content::Unknown);
                    if is_known && is_saved {
                        plan.deleted.insert(path.clone());
                    }
                }
                Content::Ignored | Content::Unknown => {}
                before => {
                    if now == Content::Unknown {
                        plan.obstacle.get_or_insert_with(|| path.clone());
                    }
                    plan.written.insert(path.clone(), before.clone());
                }
            }
        }

        plan.index = plan_index(saved, effects, current, &mut needed);
        plan.conflicts = conflicts;
        if plan.obstacle.is_none() {
            plan.obstacle = plan.find_obstacle(place)?;
        }
        plan.check_other_worktrees(place).await?;
        Ok(plan)
    }

    /// Looks for a file where a directory is needed, or the reverse.
    fn find_obstacle(&self, place: &Place) -> Result<Option<RepoPath>> {
        for path in self.written.keys() {
            let parent = capture::first_non_directory(place.root(), path)?;
            if let Some(parent) = parent.filter(|parent| !self.deleted.contains(parent)) {
                return Ok(Some(parent));
            }
            let native = path.under(place.root())?;
            if native.symlink_metadata().is_ok_and(|data| data.is_dir())
                && let Some(found) = self.remaining_file(place.root(), path)
            {
                return Ok(Some(found));
            }
        }
        Ok(None)
    }

    /// A file under a directory that would remain after the deletions.
    fn remaining_file(&self, root: &Path, directory: &RepoPath) -> Option<RepoPath> {
        let Ok(entries) = directory.under(root).map(fs::read_dir) else {
            return Some(directory.clone());
        };
        let Ok(entries) = entries else {
            return Some(directory.clone());
        };
        for entry in entries.flatten() {
            let mut path = directory.as_bytes().to_vec();
            path.push(b'/');
            path.extend_from_slice(entry.file_name().as_encoded_bytes());
            let path = RepoPath::from_git(path);
            if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                let found = self.remaining_file(root, &path);
                if found.is_some() {
                    return found;
                }
            } else if !self.deleted.contains(&path) {
                return Some(path);
            }
        }
        None
    }

    /// Moving a branch under the feet of another worktree would make all its files look modified.
    async fn check_other_worktrees(&self, place: &Place) -> Result<()> {
        if self.refs.is_empty() && self.head.is_none() {
            return Ok(());
        }
        let output = place
            .git
            .read("worktree")
            .args(["list", "--porcelain"])
            .run()
            .await?
            .text();
        if output
            .lines()
            .filter(|line| line.starts_with("worktree "))
            .count()
            < 2
        {
            return Ok(());
        }
        let head = place.git_dir.join("HEAD");
        let mut used = BTreeSet::new();
        for (name, path) in worktree_heads(place) {
            if path != head
                && let Ok(content) = fs::read_to_string(&path)
                && let Some(target) = content.trim_end().strip_prefix("ref: ")
            {
                used.insert((target.to_owned(), name));
            }
        }
        let target = self.head.iter().filter_map(|head| match head {
            HeadState::Symbolic { target } => Some(target),
            HeadState::Detached { .. } => None,
        });
        for name in self.refs.keys().chain(target) {
            if used.iter().any(|(used, _)| used == name) {
                if let Some((Some(now), Some(before))) = self.refs.get(name)
                    && has_same_files(&place.git, now, before).await?
                {
                    continue;
                }
                let name = name.strip_prefix("refs/heads/").unwrap_or(name);
                return Err(GitError::new(
                    GitErrorKind::BranchCheckedOut,
                    format!("branch '{name}' is checked out in another worktree"),
                ));
            }
        }
        Ok(())
    }
}

/// `HEAD` files of all worktrees. With reftable, those only contain a placeholder: git itself then
/// refuses to check out a branch twice, and the rest is only a matter of convenience.
fn worktree_heads(place: &Place) -> Vec<(String, PathBuf)> {
    let common_dir = match place.worktree_name.as_str() {
        "" => place.git_dir.clone(),
        name => {
            let levels = name.split('/').count();
            let common = place.git_dir.ancestors().nth(levels);
            common.unwrap_or(&place.git_dir).to_owned()
        }
    };
    let mut heads = vec![(String::new(), common_dir.join("HEAD"))];
    for entry in fs::read_dir(common_dir.join("worktrees"))
        .into_iter()
        .flatten()
        .flatten()
    {
        let name = entry.file_name().to_string_lossy().into_owned();
        heads.push((name, entry.path().join("HEAD")));
    }
    heads
}

fn plan_index(
    saved: &Saved,
    effects: &Effects,
    current: &Captured,
    needed: &mut impl FnMut(Step, UndoConflict) -> bool,
) -> IndexPlan {
    if effects.index.is_empty() {
        return IndexPlan::Keep;
    }
    let same_as = |side: fn(&Change<Vec<IndexEntry>>) -> &Vec<IndexEntry>| {
        effects.index.iter().all(|(path, change)| {
            let now = current.index.get(path).map_or(&[][..], Vec::as_slice);
            now == side(change).as_slice()
        })
    };
    if same_as(|change| &change.0) {
        return IndexPlan::Keep;
    }
    if saved.effects.is_some() && effects.index_fingerprint == current.index_fingerprint {
        needed(Step::Restore, UndoConflict::Index);
        return IndexPlan::Whole;
    }
    // Something else was staged since: keep it.
    let plain = |entry: &IndexEntry| {
        !entry.intent_to_add && matches!(entry.tag, 'H' | 'M') && entry.mode != "000000"
    };
    let is_plain = effects
        .index
        .values()
        .all(|(before, _)| before.iter().all(plain));
    if is_plain && same_as(|change| &change.1) {
        let entries = effects.index.iter();
        return IndexPlan::Entries(
            entries
                .map(|(path, change)| (path.clone(), change.0.clone()))
                .collect(),
        );
    }
    needed(Step::Conflict, UndoConflict::Index);
    IndexPlan::Whole
}

/// The files that may change, before the current state is read.
struct Stamps(BTreeMap<RepoPath, Option<Stamp>>);

impl Stamps {
    fn read(place: &Place, saved: &Saved) -> Self {
        let paths = saved.state.files.keys();
        let effects = saved
            .effects
            .iter()
            .flat_map(|effects| effects.files.keys());
        let stamp = |path: &RepoPath| Stamp::read(place.root(), path).ok().flatten();
        Self(
            paths
                .chain(effects)
                .map(|path| (path.clone(), stamp(path)))
                .collect(),
        )
    }

    fn check(&self, place: &Place, path: &RepoPath) -> Result<()> {
        let now = Stamp::read(place.root(), path)?;
        match self.0.get(path) {
            Some(stamp) if *stamp != now => Err(GitError::new(
                GitErrorKind::StaleDiff,
                format!("'{}' was modified at the same time", path.display()),
            )),
            _ => Ok(()),
        }
    }
}

async fn apply(
    place: &Place,
    saved: &Saved,
    plan: &Plan,
    current: &Captured,
    stamps: &Stamps,
) -> Result<()> {
    for path in plan.written.keys().chain(&plan.deleted) {
        stamps.check(place, path)?;
    }

    // Refs first: the most likely to be refused, and nothing else changed yet.
    if let Some(head) = &plan.head {
        set_head(&place.git, head).await?;
    }
    if let Err(error) = restore_refs(&place.git, &plan.refs).await {
        if plan.head.is_some() {
            set_head(&place.git, &current.state.head).await?;
        }
        return Err(error);
    }
    if let Some(stashes) = &plan.stashes {
        restore_stashes(&place.git, stashes).await?;
    }
    for (section, (now, before)) in &plan.config {
        restore_section(&place.git, section, now, before).await?;
    }
    if !saved.state.scope.worktree {
        return Ok(());
    }

    // The deletions first: they can make room for the rest.
    for path in &plan.deleted {
        delete_file(place, path)?;
    }
    restore_index(place, saved, plan).await?;
    restore_files(place, plan, stamps).await?;
    if let Some(operation) = &plan.operation {
        restore_operation(place, operation, &current.state.operation).await?;
    }
    if !matches!(plan.index, IndexPlan::Keep) || !plan.written.is_empty() {
        // Only updates what the index knows about unmodified files. Fails if some are modified.
        place
            .internal
            .write("update-index")
            .args(["-q", "--refresh"])
            .output()
            .await?;
    }
    Ok(())
}

async fn set_head(git: &Git, head: &HeadState) -> Result<()> {
    let command = match head {
        HeadState::Symbolic { target } => git
            .write("symbolic-ref")
            .args(["-m", "jsi-git: undo", "HEAD"])
            .rev(target),
        HeadState::Detached { oid } => git
            .write("update-ref")
            .args(["-m", "jsi-git: undo", "--no-deref", "HEAD"])
            .rev(oid),
    };
    command.run().await?;
    Ok(())
}

async fn restore_refs(
    git: &Git,
    refs: &BTreeMap<String, (Option<String>, Option<String>)>,
) -> Result<()> {
    let mut updates = Vec::new();
    for (name, change) in refs {
        // With the current value, so that git refuses if it just changed.
        let update = match change {
            (None, Some(new)) => format!("create {name}\0{new}\0"),
            (Some(old), Some(new)) => format!("update {name}\0{new}\0{old}\0"),
            (Some(old), None) => format!("delete {name}\0{old}\0"),
            (None, None) => continue,
        };
        updates.extend_from_slice(update.as_bytes());
    }
    if updates.is_empty() {
        return Ok(());
    }
    store::update_refs(git, updates).await
}

/// The list of stashes is the reflog of `refs/stash`, so it can only be written again in full.
async fn restore_stashes(git: &Git, stashes: &[Stash]) -> Result<()> {
    if !capture::read_stashes(git).await?.is_empty() {
        git.write("stash").arg("clear").run().await?;
    }
    for stash in stashes.iter().rev() {
        git.write("stash")
            .args(["store", "--quiet", "--message", &stash.message])
            .rev(&stash.oid)
            .run()
            .await?;
    }
    Ok(())
}

async fn restore_section(
    git: &Git,
    section: &str,
    now: &[Variable],
    before: &[Variable],
) -> Result<()> {
    if !now.is_empty() {
        git.write("config")
            .args(["--local", "--remove-section"])
            .rev(section)
            .run()
            .await?;
    }
    for (key, value) in before {
        let value = value.as_deref().unwrap_or("true");
        git.write("config")
            .args(["--local", "--add", "--", key, value])
            .run()
            .await?;
    }
    Ok(())
}

async fn restore_operation(
    place: &Place,
    before: &OperationState,
    current: &OperationState,
) -> Result<()> {
    let names: Vec<&String> = before.files.keys().collect();
    let oids: Vec<String> = before.files.values().cloned().collect();
    // All contents are read before anything is deleted.
    let contents = store::read_blobs(&place.internal, &oids).await?;
    let mut files = Vec::new();
    for (name, content) in names.into_iter().zip(contents) {
        let content = content.ok_or_else(|| {
            GitError::new(
                GitErrorKind::CorruptRepository,
                "the operation in progress was not saved completely",
            )
        })?;
        files.push((place.git_dir.join(name), content));
    }

    capture::remove_operation_files(&place.git_dir)?;
    for (path, content) in files {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(path, content)?;
    }
    for name in current
        .refs
        .keys()
        .filter(|name| !before.refs.contains_key(*name))
    {
        place
            .internal
            .write("update-ref")
            .args(["--no-deref", "-d"])
            .rev(name)
            .run()
            .await?;
    }
    for (name, oid) in &before.refs {
        place
            .internal
            .write("update-ref")
            .arg("--no-deref")
            .revs([name, oid])
            .run()
            .await?;
    }
    Ok(())
}

async fn restore_index(place: &Place, saved: &Saved, plan: &Plan) -> Result<()> {
    match &plan.index {
        IndexPlan::Keep => Ok(()),
        IndexPlan::Whole => {
            let content = match &saved.state.index {
                Some(oid) => Some(store::read_blob(&place.internal, oid).await?),
                None => None,
            };
            replace_index(
                &place.index_path(),
                content.as_deref(),
                saved.state.index_time,
            )
        }
        IndexPlan::Entries(entries) => {
            let mut input = Vec::new();
            for (path, entries) in entries {
                let mut line = |data: String| {
                    input.extend_from_slice(data.as_bytes());
                    input.push(b'\t');
                    input.extend_from_slice(path.as_bytes());
                    input.push(0);
                };
                line(format!("0 {}", place.no_oid()));
                for entry in entries {
                    line(format!("{} {} {}", entry.mode, entry.oid, entry.stage));
                }
            }
            place
                .internal
                .write("update-index")
                .args(["-z", "--index-info"])
                .stdin(input)
                .run()
                .await?;
            Ok(())
        }
    }
}

/// Replaces the index like git does: through a lock file, renamed once complete.
///
/// `time` is when this content was written, in seconds. With the current date, git would trust what
/// the index says about files that changed since, within the same second and with the same size.
fn replace_index(index: &Path, content: Option<&[u8]>, time: u64) -> Result<()> {
    struct Lock(PathBuf);
    impl Drop for Lock {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0);
        }
    }

    let path = index.with_extension("lock");
    let mut file = fs::File::create_new(&path).map_err(|error| match error.kind() {
        io::ErrorKind::AlreadyExists => GitError::new(
            GitErrorKind::LockHeld,
            "another git process is changing this repository",
        ),
        _ => error.into(),
    })?;
    // Harmless once renamed.
    let _lock = Lock(path.clone());
    let Some(content) = content else {
        drop(file);
        return match fs::remove_file(index) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error.into()),
            _ => Ok(()),
        };
    };
    io::Write::write_all(&mut file, content)?;
    // For git, 0 would mean that every file can be trusted, and 1 that none can.
    file.set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(time.max(1)))?;
    file.sync_all()?;
    if let Ok(data) = fs::metadata(index) {
        file.set_permissions(data.permissions())?;
    }
    drop(file);
    rename(&path, index)?;
    Ok(())
}

/// On Windows, an antivirus or an indexer can hold the target for a moment.
fn rename(from: &Path, to: &Path) -> io::Result<()> {
    let mut attempts = if cfg!(windows) { 10 } else { 1 };
    loop {
        attempts -= 1;
        match fs::rename(from, to) {
            Err(error) if attempts > 0 && error.kind() == io::ErrorKind::PermissionDenied => {
                std::thread::sleep(Duration::from_millis(50));
            }
            result => return result,
        }
    }
}

/// Deletes a file, and its directories if they become empty.
fn delete_file(place: &Place, path: &RepoPath) -> Result<()> {
    let native = path.under(place.root())?;
    match fs::remove_file(&native) {
        Err(error) if !capture::is_missing(&error) => return Err(error.into()),
        _ => {}
    }
    for parent in native.ancestors().skip(1) {
        // Fails if it is not empty.
        if parent == place.root() || fs::remove_dir(parent).is_err() {
            break;
        }
    }
    Ok(())
}

async fn restore_files(place: &Place, plan: &Plan, stamps: &Stamps) -> Result<()> {
    // Directories that only contained empty directories, where a file must go.
    for path in plan.written.keys() {
        let native = path.under(place.root())?;
        if native.symlink_metadata().is_ok_and(|data| data.is_dir()) {
            remove_empty_directories(&native)?;
        }
    }

    let mut batch = Vec::new();
    let mut batch_size = 0;
    let mut clean = Vec::new();
    for (path, content) in &plan.written {
        let (Content::File { size, .. } | Content::Link { size, .. }) = content else {
            clean.extend_from_slice(path.as_bytes());
            clean.push(0);
            continue;
        };
        batch.push((path, content));
        batch_size += size;
        if batch_size > BATCH_BYTES {
            write_batch(place, stamps, &std::mem::take(&mut batch)).await?;
            batch_size = 0;
        }
    }
    write_batch(place, stamps, &batch).await?;

    if !clean.is_empty() {
        // First tell the index about the files that already have the right content, which are then
        // left alone.
        place
            .internal
            .write("update-index")
            .args(["-q", "--refresh"])
            .output()
            .await?;
        place
            .git
            .write("checkout-index")
            .args(["--force", "--index", "-z", "--stdin"])
            .stdin(clean)
            .run()
            .await?;
    }
    Ok(())
}

fn remove_empty_directories(directory: &Path) -> io::Result<()> {
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            remove_empty_directories(&entry.path())?;
        }
    }
    fs::remove_dir(directory)
}

async fn write_batch(
    place: &Place,
    stamps: &Stamps,
    files: &[(&RepoPath, &Content)],
) -> Result<()> {
    let oids: Vec<String> = files
        .iter()
        .filter_map(|(_, content)| match content {
            Content::File { oid, .. } | Content::Link { oid, .. } => Some(oid.clone()),
            _ => None,
        })
        .collect();
    let contents = store::read_blobs(&place.internal, &oids).await?;
    for ((path, content), data) in files.iter().zip(contents) {
        let data = data.ok_or_else(|| {
            GitError::new(
                GitErrorKind::CorruptRepository,
                format!("the content of '{}' was not saved", path.display()),
            )
        })?;
        stamps.check(place, path)?;
        write_file(place.root(), path, content, &data)?;
    }
    Ok(())
}

/// Writes a file next to its place, then renames it: an error never leaves half a file.
fn write_file(root: &Path, path: &RepoPath, content: &Content, data: &[u8]) -> Result<()> {
    let native = path.under(root)?;
    let Some(parent) = native.parent() else {
        return Err(GitError::invalid(format!(
            "invalid path '{}'",
            path.display()
        )));
    };
    let current = native.symlink_metadata().ok();
    let is_file = current.as_ref().is_some_and(fs::Metadata::is_file);
    if let Content::File { mode, .. } = content
        && is_file
        && fs::read(&native).is_ok_and(|current| current == data)
    {
        set_mode(&native, *mode)?;
        return Ok(());
    }

    fs::create_dir_all(parent)?;
    let temporary = parent.join(format!(".jsi-git-{}.tmp", std::process::id()));
    let _ = fs::remove_file(&temporary);
    let written = match content {
        Content::Link { .. } => os_string_from_bytes(data.to_vec()).and_then(|target| {
            symlink(Path::new(&target), &temporary)?;
            Ok(())
        }),
        Content::File { mode, .. } => fs::File::create_new(&temporary)
            .and_then(|mut file| {
                // Before the content is there: it may be private.
                set_mode(&temporary, *mode)?;
                io::Write::write_all(&mut file, data)
            })
            .map_err(GitError::from),
        _ => Err(GitError::invalid("not a saved file")),
    };
    let result = written.and_then(|()| Ok(rename(&temporary, &native)?));
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

#[cfg(unix)]
fn set_mode(path: &Path, mode: u32) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(mode))
}

#[cfg(not(unix))]
fn set_mode(_: &Path, _: u32) -> io::Result<()> {
    Ok(())
}

#[cfg(unix)]
fn symlink(target: &Path, link: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(target, link)
}

#[cfg(windows)]
fn symlink(target: &Path, link: &Path) -> io::Result<()> {
    std::os::windows::fs::symlink_file(target, link)
}
