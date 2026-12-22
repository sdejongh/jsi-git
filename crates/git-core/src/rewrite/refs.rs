//! What designates commits: refs, tags and worktrees, and how they move.

use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

use tokio_util::sync::CancellationToken;

use super::{
    Computed, RefRewrite, Repository, RewriteRefusal, RewriteScope, RewrittenRefKind, Step, Stop,
    WorktreeRewrite,
    edit::diff_trees,
    history::TextFilter,
    objects::{Headed, Kind, Objects, Oid},
};
use crate::{
    error::{GitError, GitErrorKind, Result},
    parse::split_once,
    path::os_string_from_bytes,
    refs::parse_records,
    repo,
    runner::Git,
    stash, text,
};

/// Restore points: never listed, never rewritten.
const PRIVATE: &[u8] = b"refs/jsi-git/";

#[derive(Debug, Clone)]
pub(super) struct Ref {
    /// As `update-ref` takes it from the current worktree.
    pub name: Vec<u8>,
    pub kind: RewrittenRefKind,
    pub oid: Oid,
}

impl Ref {
    pub fn is_in(&self, scope: &RewriteScope) -> bool {
        use RewrittenRefKind::{Branch, DetachedHead, Tag};
        match scope {
            RewriteScope::Branches => matches!(self.kind, Branch | DetachedHead),
            RewriteScope::BranchesAndTags => matches!(self.kind, Branch | Tag | DetachedHead),
            RewriteScope::Refs { names } => {
                self.name.starts_with(b"refs/")
                    && !self.name.starts_with(b"refs/remotes/")
                    && names
                        .iter()
                        .any(|name| name.as_str().as_bytes() == self.name)
            }
        }
    }

    /// The commit it leads to, through tags.
    pub fn commit(&self, tags: &Tags) -> Option<Oid> {
        let mut oid = self.oid;
        let mut kind = tags.kinds.get(&oid)?;
        while let Some(tag) = tags.objects.get(&oid) {
            oid = tag.oid("object").ok()?;
            kind = tags.kinds.get(&oid)?;
        }
        (kind == "commit").then_some(oid)
    }
}

/// Annotated tags, and the type of what refs and tags designate.
pub(super) struct Tags {
    objects: HashMap<Oid, Headed>,
    kinds: HashMap<Oid, String>,
}

/// All refs but restore points and symbolic refs, which follow the others.
pub(super) async fn read(objects: &Objects) -> Result<Vec<Ref>> {
    let output = objects
        .git
        .read("for-each-ref")
        .arg("--format=%(refname)%00%(objectname)%00%(symref)%00")
        .run()
        .await?;
    let refs = parse_records(&output, |name, fields| {
        let oid = Oid::parse(fields.next()?)?;
        let is_symbolic = !fields.next()?.is_empty();
        let kind = if name.starts_with(b"refs/heads/") {
            RewrittenRefKind::Branch
        } else if name.starts_with(b"refs/tags/") {
            RewrittenRefKind::Tag
        } else {
            RewrittenRefKind::Other
        };
        let reference = Ref {
            name: name.to_vec(),
            kind,
            oid,
        };
        Ok((!is_symbolic && !name.starts_with(PRIVATE)).then_some(reference))
    })?;
    Ok(refs
        .into_iter()
        .flatten()
        // Its entries are listed on their own.
        .filter(|reference| reference.name != b"refs/stash")
        .collect())
}

pub(super) async fn read_tags(objects: &Objects, refs: &[Ref]) -> Result<Tags> {
    let mut tags = Tags {
        objects: HashMap::new(),
        kinds: HashMap::new(),
    };
    let mut next: Vec<Oid> = refs.iter().map(|reference| reference.oid).collect();
    while !next.is_empty() {
        next.sort_unstable();
        next.dedup();
        next.retain(|oid| !tags.kinds.contains_key(oid));
        let mut to_read = Vec::new();
        for (oid, info) in next.iter().zip(objects.info(&next).await?) {
            let Some((kind, _)) = info else { continue };
            if kind == "tag" {
                to_read.push(*oid);
            }
            tags.kinds.insert(*oid, kind);
        }
        next.clear();
        objects
            .read(&to_read, |oid, data| {
                let tag = Headed::parse(data);
                next.push(tag.oid("object")?);
                tags.objects.insert(oid, tag);
                Ok(())
            })
            .await?;
    }
    Ok(tags)
}

pub(super) struct Worktree {
    pub path: Vec<u8>,
    /// `None` if nothing is committed yet.
    head: Option<Oid>,
    /// Full name.
    branch: Option<Vec<u8>>,
    is_current: bool,
    is_missing: bool,
    /// Name of its HEAD for the current worktree. `None` if it cannot be known.
    head_name: Option<Vec<u8>>,
}

impl Worktree {
    /// Whether it is on this branch, or this is its own HEAD.
    pub fn is_on(&self, name: &[u8]) -> bool {
        match &self.branch {
            Some(branch) => branch == name,
            None => self.head_name.as_deref() == Some(name),
        }
    }

    /// Name of its own HEAD, seen from the current worktree.
    pub fn head_name(&self) -> Option<Vec<u8>> {
        self.head_name.clone()
    }

    /// `None` if it is missing.
    pub fn existing_directory(&self) -> Result<Option<PathBuf>> {
        if self.is_missing {
            return Ok(None);
        }
        self.directory().map(Some)
    }

    fn directory(&self) -> Result<PathBuf> {
        os_string_from_bytes(self.path.clone()).map(PathBuf::from)
    }
}

/// The worktrees with files, the main one first.
pub(super) async fn worktrees(git: &Git) -> Result<Vec<Worktree>> {
    let output = git
        .read("worktree")
        .args(["list", "--porcelain", "-z"])
        .run()
        .await?;
    // On Windows, the same directory can be written with short or long names.
    let real = |path: PathBuf| path.canonicalize().unwrap_or(path);
    let current = real(repo::git_dir(git).await?);
    let mut worktrees: Vec<Worktree> = Vec::new();
    let mut is_first = true;
    let mut records = Vec::new();
    // Each attribute ends with NUL, and so does each worktree.
    for line in output.nul_fields() {
        if let Some(path) = line.strip_prefix(b"worktree ") {
            records.push((path, Vec::new()));
        } else if let Some((_, attributes)) = records.last_mut() {
            attributes.push(split_once(line, b' ').unwrap_or((line, b"")));
        }
    }
    for (path, attributes) in records {
        let is_main = std::mem::take(&mut is_first);
        let get = |name: &str| {
            attributes
                .iter()
                .find(|(key, _)| *key == name.as_bytes())
                .map(|(_, value)| *value)
        };
        if get("bare").is_some() {
            continue;
        }
        let mut worktree = Worktree {
            path: path.to_vec(),
            head: match get("HEAD") {
                Some(oid) if oid.iter().any(|digit| *digit != b'0') => Some(Oid::parse(oid)?),
                _ => None,
            },
            branch: get("branch").map(<[u8]>::to_vec),
            is_current: false,
            is_missing: true,
            head_name: is_main.then(|| b"main-worktree/HEAD".to_vec()),
        };
        let directory = worktree.directory()?;
        if directory.is_dir()
            && let Ok(git_dir) = repo::git_dir(&git.at(&directory)).await
        {
            worktree.is_missing = false;
            worktree.is_current = real(git_dir.clone()) == current;
            if worktree.is_current {
                worktree.head_name = Some(b"HEAD".to_vec());
            } else if !is_main && let Some(id) = git_dir.file_name() {
                let id = id.as_encoded_bytes();
                worktree.head_name = Some([b"worktrees/", id, b"/HEAD"].concat());
            }
        }
        worktrees.push(worktree);
    }
    Ok(worktrees)
}

/// The stashes, by name such as `stash@{0}`.
pub(super) async fn stashes(git: &Git, worktrees: &[Worktree]) -> Result<Vec<(String, Oid)>> {
    // They are shared by all worktrees, but git refuses to list them without one.
    let Some(worktree) = worktrees.iter().find(|worktree| !worktree.is_missing) else {
        return Ok(Vec::new());
    };
    stash::list(&git.at(worktree.directory()?))
        .await?
        .into_iter()
        .map(|entry| {
            let name = format!("stash@{{{}}}", entry.index);
            Ok((name, Oid::parse(entry.oid.as_bytes())?))
        })
        .collect()
}

/// The HEADs that no branch would move.
pub(super) fn detached_heads(worktrees: &[Worktree]) -> Vec<Ref> {
    worktrees
        .iter()
        .filter(|worktree| worktree.branch.is_none())
        .filter_map(|worktree| {
            Some(Ref {
                // A path is never a ref that can be updated: it is only reported.
                name: worktree
                    .head_name
                    .clone()
                    .unwrap_or_else(|| worktree.path.clone()),
                kind: match worktree.head_name {
                    Some(_) => RewrittenRefKind::DetachedHead,
                    None => RewrittenRefKind::Other,
                },
                oid: worktree.head?,
            })
        })
        .collect()
}

/// A ref that moves.
pub(super) struct Update {
    pub name: Vec<u8>,
    kind: RewrittenRefKind,
    old: Oid,
    pub new: Option<Oid>,
    /// Trees before and after, if it leads to a commit.
    trees: Option<(Oid, Oid)>,
}

impl Update {
    pub fn to_dto(&self) -> RefRewrite {
        RefRewrite {
            name: text::escape(&self.name),
            kind: self.kind,
            old: self.old.to_string(),
            new: self.new.map(|oid| oid.to_string()),
            content_changed: self.new.is_none() || self.trees.is_some_and(|(old, new)| old != new),
        }
    }
}

/// Where everything goes.
pub(super) struct Moved<'a> {
    pub commits: &'a HashMap<Oid, Option<Oid>>,
    pub tags: &'a Tags,
    pub text: &'a TextFilter<'a>,
}

impl Moved<'_> {
    /// Computes the new target of refs, creating tags if needed. Returns the updates, and the names
    /// of the refs that lose a signature.
    pub async fn updates(
        &self,
        objects: &mut Objects,
        refs: Vec<Ref>,
        worktrees: &[Worktree],
    ) -> Result<(Vec<Update>, Vec<String>)> {
        let mut updates = Vec::new();
        let mut unsigned = Vec::new();
        let mut commits = Vec::new();
        for reference in refs {
            let mut lost_signature = false;
            let new = self.target(objects, reference.oid, &mut lost_signature)?;
            if new == Some(reference.oid) {
                continue;
            }
            let old_commit = reference.commit(self.tags);
            let new_commit = old_commit
                .and_then(|commit| self.commits.get(&commit).copied().unwrap_or(Some(commit)));
            commits.push(old_commit.zip(new_commit));
            if lost_signature {
                unsigned.push(text::escape(&reference.name));
            }
            updates.push(Update {
                name: reference.name,
                kind: reference.kind,
                old: reference.oid,
                new,
                trees: None,
            });
        }
        objects.flush().await?;

        let mut oids: Vec<Oid> = commits
            .iter()
            .flatten()
            .flat_map(|(old, new)| [*old, *new])
            .collect();
        oids.sort_unstable();
        oids.dedup();
        let mut trees = HashMap::new();
        objects
            .read(&oids, |oid, data| {
                trees.insert(oid, Headed::parse(data).tree()?);
                Ok(())
            })
            .await?;
        for (update, commits) in updates.iter_mut().zip(commits) {
            update.trees = commits.map(|(old, new)| (trees[&old], trees[&new]));
        }
        // Those that are checked out first: the user looks at them.
        updates.sort_by_key(|update| {
            !worktrees
                .iter()
                .any(|worktree| worktree.is_current && worktree.is_on(&update.name))
        });
        Ok((updates, unsigned))
    }

    fn target(
        &self,
        objects: &mut Objects,
        oid: Oid,
        lost_signature: &mut bool,
    ) -> Result<Option<Oid>> {
        let Some(tag) = self.tags.objects.get(&oid) else {
            return Ok(self.commits.get(&oid).copied().unwrap_or(Some(oid)));
        };
        let old = tag.oid("object")?;
        let Some(new) = self.target(objects, old, lost_signature)? else {
            return Ok(None);
        };
        let mut tag = tag.clone();
        let is_text_changed = self.text.apply(&mut tag);
        if new == old && !is_text_changed {
            return Ok(Some(oid));
        }
        tag.set("object", new.to_string().as_bytes());
        *lost_signature |= tag.unsign_tag();
        objects.add(Kind::Tag, tag.to_bytes()).map(Some)
    }
}

/// Which of `refs` contain some of the `affected` commits, and how many of these they contain.
pub(super) async fn holders(
    objects: &Objects,
    affected: &HashSet<Oid>,
    refs: &[(String, Oid)],
) -> Result<(Vec<String>, u32)> {
    if refs.is_empty() || affected.is_empty() {
        return Ok((Vec::new(), 0));
    }
    let tips: Vec<Oid> = refs.iter().map(|(_, oid)| *oid).collect();
    let output = objects
        .git
        .read("rev-list")
        .args(["--topo-order", "--reverse", "--parents", "--stdin"])
        .stdin(super::objects::lines(&tips))
        .run()
        .await?;
    let mut holding: HashSet<Oid> = HashSet::new();
    let mut count = 0;
    for line in output.stdout.split(|byte| *byte == b'\n') {
        let mut oids = line
            .split(|byte| *byte == b' ')
            .filter(|oid| !oid.is_empty())
            .map(Oid::parse);
        let Some(commit) = oids.next().transpose()? else {
            continue;
        };
        let is_affected = affected.contains(&commit);
        count += u32::from(is_affected);
        let mut holds = is_affected;
        for parent in oids {
            holds |= holding.contains(&parent?);
        }
        if holds {
            holding.insert(commit);
        }
    }
    let names = refs
        .iter()
        .filter(|(_, oid)| holding.contains(oid))
        .map(|(name, _)| name.clone())
        .collect();
    Ok((names, count))
}

/// A worktree whose HEAD moves.
pub(super) struct WorktreeUpdate {
    pub dto: WorktreeRewrite,
    directory: PathBuf,
    head_name: Option<Vec<u8>>,
    /// Trees before and after, if files must change.
    trees: Option<(Oid, Oid)>,
}

/// Finds the worktrees to update, and checks that it is possible.
pub(super) async fn check_worktrees(
    objects: &Objects,
    worktrees: &[Worktree],
    updates: &[Update],
) -> Step<Vec<WorktreeUpdate>> {
    let mut concerned = Vec::new();
    for worktree in worktrees {
        let directory = worktree.directory()?;
        if !worktree.is_missing {
            // Its state refers to the old commits, whatever the branch.
            let operations = repo::operations(&objects.git.at(&directory)).await?;
            if let Some(operation) = operations.first() {
                return Err(Stop::Refused(RewriteRefusal::OperationInProgress {
                    worktree: text::escape(&worktree.path),
                    operation: operation.kind,
                }));
            }
        }
        let Some(update) = updates.iter().find(|update| worktree.is_on(&update.name)) else {
            continue;
        };
        let changed = update.trees.filter(|(old, new)| old != new);
        concerned.push(WorktreeUpdate {
            dto: WorktreeRewrite {
                path: text::escape(&worktree.path),
                is_current: worktree.is_current,
                branch: worktree.branch.as_ref().map(|branch| {
                    let branch = branch.strip_prefix(b"refs/heads/").unwrap_or(branch);
                    text::escape(branch)
                }),
                content_changed: changed.is_some(),
                is_missing: worktree.is_missing,
            },
            directory,
            head_name: worktree.head_name(),
            trees: changed.filter(|_| !worktree.is_missing),
        });
    }
    for worktree in &concerned {
        let Some(trees) = worktree.trees else {
            continue;
        };
        let git = objects.git.at(&worktree.directory);
        let index = git
            .read("rev-parse")
            .args(["--path-format=absolute", "--git-path", "index"])
            .run()
            .await?
            .stdout;
        let index = index.strip_suffix(b"\n").unwrap_or(&index).to_vec();
        // On a copy, because the index must be refreshed first: git compares dates of files.
        let temporary = tempfile::tempdir().map_err(GitError::from)?;
        let copy = temporary.path().join("index");
        match copy_index(Path::new(&os_string_from_bytes(index)?), &copy) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(GitError::from(error).into()),
        }
        let git = git.with_env("GIT_INDEX_FILE", &copy);
        if let Err(error) = move_files(&git, trees, true).await {
            if matches!(
                error.kind,
                GitErrorKind::DirtyWorktree | GitErrorKind::UnmergedFiles
            ) {
                return Err(Stop::Refused(RewriteRefusal::DirtyWorktree {
                    worktree: worktree.dto.path.clone(),
                    detail: error.message,
                }));
            }
            return Err(error.into());
        }
        let ignored = ignored_in_the_way(objects, &worktree.directory, trees).await?;
        if !ignored.is_empty() {
            return Err(Stop::Refused(RewriteRefusal::DirtyWorktree {
                worktree: worktree.dto.path.clone(),
                detail: format!("ignored files would be overwritten: {}", ignored.join(", ")),
            }));
        }
    }
    Ok(concerned)
}

/// Copies an index with its date: git trusts what the index says about the files that are older.
fn copy_index(index: &Path, copy: &Path) -> std::io::Result<()> {
    let modified = fs::metadata(index)?.modified()?;
    fs::copy(index, copy)?;
    let copy = fs::File::options().write(true).open(copy)?;
    copy.set_modified(modified)
}

/// The ignored files that new ones would replace. Git considers that they can be lost, but they are
/// often the only copy of a local configuration, and a restore point does not contain them.
async fn ignored_in_the_way(
    objects: &Objects,
    directory: &Path,
    (old, new): (Oid, Oid),
) -> Result<Vec<String>> {
    // The file systems of Windows and macOS usually do not distinguish case.
    let fold = |path: &[u8]| -> Vec<u8> {
        if cfg!(any(windows, target_os = "macos")) {
            String::from_utf8_lossy(path).to_lowercase().into_bytes()
        } else {
            path.to_vec()
        }
    };
    let mut added = HashSet::new();
    let mut parents = HashSet::new();
    let mut is_occupied = false;
    for (path, (before, _)) in diff_trees(objects, old, new).await? {
        if before.is_some() {
            continue;
        }
        let mut ends = (0..path.len()).filter(|end| path[*end] == b'/');
        let exists = |path: &[u8], is_parent: bool| -> Result<bool> {
            let path = directory.join(os_string_from_bytes(path.to_vec())?);
            Ok(fs::symlink_metadata(path).is_ok_and(|data| !(is_parent && data.is_dir())))
        };
        is_occupied = is_occupied
            || exists(&path, false)?
            || ends.try_fold(false, |found, end| {
                Ok::<_, GitError>(found || exists(&path[..end], true)?)
            })?;
        parents.extend(
            (0..path.len())
                .filter(|end| path[*end] == b'/')
                .map(|end| fold(&path[..end])),
        );
        added.insert(fold(&path));
    }
    if !is_occupied {
        return Ok(Vec::new());
    }
    let output = objects
        .git
        .at(directory)
        .read("ls-files")
        .args(["--others", "--ignored", "--exclude-standard", "-z"])
        .run()
        .await?;
    let is_replaced = |path: &[u8]| {
        let path = fold(path);
        parents.contains(&path)
            || added.contains(&path)
            || (0..path.len()).any(|end| path[end] == b'/' && added.contains(&path[..end]))
    };
    Ok(output
        .nul_fields()
        .filter(|path| !path.is_empty() && is_replaced(path))
        .take(10)
        .map(text::escape)
        .collect())
}

/// Goes from one tree to another as when switching branches, keeping local changes.
async fn move_files(git: &Git, (old, new): (Oid, Oid), dry_run: bool) -> Result<()> {
    git.write("update-index")
        .args(["-q", "--refresh"])
        // 1: some files are modified. 128: the index is locked, which the next command explains.
        .ok_codes(&[0, 1, 128])
        .run()
        .await?;
    git.write("read-tree")
        .args(["-m", "-u", "--no-recurse-submodules"])
        .arg_if(dry_run, "--dry-run")
        .revs([old.to_string(), new.to_string()])
        .run()
        .await?;
    Ok(())
}

/// Refuses if some refs are not where the plan found them.
pub(super) async fn check_unmoved(objects: &Objects, planned: &[RefRewrite]) -> Step<()> {
    let worktrees = worktrees(&objects.git).await?;
    let current: HashMap<String, String> = read(objects)
        .await?
        .into_iter()
        .chain(detached_heads(&worktrees))
        .map(|reference| (text::escape(&reference.name), reference.oid.to_string()))
        .collect();
    let names: Vec<String> = planned
        .iter()
        .filter(|planned| current.get(&planned.name) != Some(&planned.old))
        .map(|planned| planned.name.clone())
        .collect();
    if names.is_empty() {
        Ok(())
    } else {
        Err(Stop::Refused(RewriteRefusal::RefsMoved { names }))
    }
}

/// Moves the refs together, then updates the files. Puts everything back if that fails.
pub(super) async fn apply(repository: &Repository, computed: &Computed, reason: &str) -> Step<()> {
    // A cancellation in the middle would leave files that do not match the branch.
    let git = &repository.git.with_cancel(CancellationToken::new());
    let moves: Vec<Move<'_>> = computed
        .updates
        .iter()
        .map(|update| (&update.name[..], Some(update.old), update.new))
        .collect();
    let back: Vec<Move<'_>> = moves
        .iter()
        .map(|(name, old, new)| (*name, *new, *old))
        .collect();
    let is_reftable = repository.common_dir.join("reftable").exists();
    let heads: Vec<(Git, usize)> = computed
        .worktrees
        .iter()
        .filter(|worktree| is_reftable && !worktree.dto.is_current && !worktree.dto.is_missing)
        .filter_map(|worktree| {
            let index = moves
                .iter()
                .position(|(name, ..)| worktree.head_name.as_deref() == Some(*name))?;
            Some((git.at(&worktree.directory), index))
        })
        .collect();
    if let Err(error) = update_all(git, &moves, &back, &heads, reason).await {
        let objects = Objects::new(git.clone(), repository.format);
        check_unmoved(&objects, &computed.plan.refs).await?;
        return Err(error.into());
    }
    let mut done = Vec::new();
    for worktree in &computed.worktrees {
        let Some((old, new)) = worktree.trees else {
            continue;
        };
        let git_there = git.at(&worktree.directory);
        if let Err(mut error) = move_files(&git_there, (old, new), false).await {
            let reason = "rewrite: failed, going back";
            update_all(git, &back, &moves, &heads, reason).await?;
            let objects = Objects::new(git.clone(), repository.format);
            let directory = &worktree.directory;
            if let Err(second) = put_files_back(&objects, directory, (old, new)).await {
                error.message += &format!(" Some files could not be put back: {}", second.message);
            }
            for (git_there, trees) in done {
                move_files(&git_there, trees, false).await?;
            }
            return Err(error.into());
        }
        done.push((git_there, (new, old)));
    }
    Ok(())
}

/// After git stopped in the middle of [`move_files`], for example because another program has a file
/// open on Windows: the index did not change, but some files did. Only touches those that have
/// exactly the new content, or are missing: the others are not the work of git.
async fn put_files_back(objects: &Objects, directory: &Path, (old, new): (Oid, Oid)) -> Result<()> {
    let git = objects.git.at(directory);
    let changes = diff_trees(objects, old, new).await?;
    let temporary = tempfile::tempdir()?;
    let of_new = git.with_env("GIT_INDEX_FILE", temporary.path().join("index"));
    let tree = [new.to_string()];
    of_new.write("read-tree").revs(tree).run().await?;
    of_new
        .write("update-index")
        .args(["-q", "--refresh"])
        .ok_codes(&[0, 1])
        .run()
        .await?;
    let different = of_new
        .read("diff-files")
        .args(["--name-only", "--no-relative", "-z"])
        .run()
        .await?;
    let different: HashSet<&[u8]> = different.nul_fields().collect();
    let index = git.read("ls-files").arg("-z").run().await?;
    let index: HashSet<&[u8]> = index.nul_fields().collect();

    let mut to_restore = Vec::new();
    for (path, (before, after)) in &changes {
        let native = directory.join(os_string_from_bytes(path.to_vec())?);
        let is_new = after.is_some() && !different.contains(&path[..]);
        if before.is_none() && is_new && !index.contains(&path[..]) {
            // A submodule is an empty directory.
            let _ = fs::remove_file(&native).or_else(|_| fs::remove_dir(&native));
            let parents = native.ancestors().skip(1);
            for parent in parents.take_while(|parent| *parent != directory) {
                if fs::remove_dir(parent).is_err() {
                    break; // Not empty.
                }
            }
        } else if before.is_some()
            && index.contains(&path[..])
            && (is_new || fs::symlink_metadata(&native).is_err())
        {
            to_restore.extend_from_slice(path);
            to_restore.push(0);
        }
    }
    git.write("checkout-index")
        .args(["-f", "-u", "-q", "-z", "--stdin"])
        .stdin(to_restore)
        .run()
        .await?;
    Ok(())
}

/// The name of a ref, where it is, and where it goes.
type Move<'a> = (&'a [u8], Option<Oid>, Option<Oid>);

/// Moves refs in one transaction, then the detached HEADs of other worktrees that cannot be in it:
/// with reftable, git 2.54 says that it moved them, but does not. `back` is the reverse of `moves`,
/// and `heads` are indexes in both.
async fn update_all(
    git: &Git,
    moves: &[Move<'_>],
    back: &[Move<'_>],
    heads: &[(Git, usize)],
    reason: &str,
) -> Result<()> {
    let together = |all: &[Move<'_>]| -> Vec<(Vec<u8>, Option<Oid>, Option<Oid>)> {
        all.iter()
            .enumerate()
            .filter(|(index, _)| !heads.iter().any(|(_, head)| head == index))
            .map(|(_, (name, old, new))| (name.to_vec(), *old, *new))
            .collect()
    };
    let of_head = |(_, old, new): Move<'_>| vec![(b"HEAD".to_vec(), old, new)];
    update_refs(git, together(moves), reason).await?;
    for (position, (there, index)) in heads.iter().enumerate() {
        if let Err(error) = update_refs(there, of_head(moves[*index]), reason).await {
            for (there, index) in &heads[..position] {
                update_refs(there, of_head(back[*index]), reason).await?;
            }
            update_refs(git, together(back), reason).await?;
            return Err(error);
        }
    }
    Ok(())
}

/// Moves, deletes or creates refs in one transaction, if they all have their expected value.
async fn update_refs(
    git: &Git,
    updates: Vec<(Vec<u8>, Option<Oid>, Option<Oid>)>,
    reason: &str,
) -> Result<()> {
    let mut input = Vec::new();
    for (name, old, new) in updates {
        // A detached HEAD moves itself. For the others it makes no difference.
        input.extend_from_slice(b"option no-deref\0");
        let (verb, oids) = match (old, new) {
            (Some(old), Some(new)) => ("update", vec![new, old]),
            (None, Some(new)) => ("create", vec![new]),
            (Some(old), None) => ("delete", vec![old]),
            (None, None) => continue,
        };
        input.extend_from_slice(verb.as_bytes());
        input.push(b' ');
        input.extend_from_slice(&name);
        input.push(0);
        for oid in oids {
            input.extend_from_slice(oid.to_string().as_bytes());
            input.push(0);
        }
    }
    git.write("update-ref")
        .args(["-m", reason, "--stdin", "-z"])
        .stdin(input)
        .run()
        .await?;
    Ok(())
}
