//! The list of repositories: groups, order, open tabs.

use std::{
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

use git_core::{
    Git, GitError, GitErrorKind,
    repo::Repo,
    unopened::{Shape, Unopened},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;
use ts_rs::TS;

use crate::{
    error::{AppError, AppErrorKind, AppResult},
    ids::{GroupId, RepoId},
    store::{Document, Store},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum RepoKind {
    Normal,
    Bare,
    /// Added with `git worktree add`.
    LinkedWorktree,
    Submodule,
}

/// A repository as saved. Its paths have their canonical form.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedRepo {
    pub id: RepoId,
    /// Chosen by the user, otherwise that of the folder.
    #[serde(default)]
    pub name: Option<String>,
    /// Root of the worktree, or the git directory of a bare repository.
    pub path: PathBuf,
    /// What tells repositories apart: two worktrees of a repository have different ones.
    pub git_dir: PathBuf,
    /// Shared by the worktrees of a repository.
    pub common_dir: PathBuf,
    pub kind: RepoKind,
    #[serde(default)]
    pub group_id: Option<GroupId>,
    #[serde(default)]
    pub last_opened_at: Option<u64>,
    /// The view displayed last. Only the UI knows what it means.
    #[serde(default)]
    pub last_view: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RepoGroup {
    pub id: GroupId,
    pub name: String,
    #[serde(default)]
    pub collapsed: bool,
}

/// A folder whose repository can run programs: the user said so, or the app created it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustedFolder {
    /// Root of the worktree, or the git directory of a bare repository. Canonical.
    path: PathBuf,
    /// If another repository takes the place of this one in the folder through a `.git` file, the
    /// user is asked again.
    common_dir: PathBuf,
}

impl TrustedFolder {
    /// The worktrees of a repository share its trust, because they share its configuration and its
    /// hooks. A folder that only claims to be one of them does not.
    fn covers(&self, found: &Unopened) -> bool {
        self.common_dir == found.common_dir
            && (found.shape != Shape::Elsewhere || self.path == found.path)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedRegistry {
    groups: Vec<RepoGroup>,
    repositories: Vec<SavedRepo>,
    open_tabs: Vec<RepoId>,
    active_tab: Option<RepoId>,
    trusted: Vec<TrustedFolder>,
}

/// A repository, as the UI sees it. Its branch, its changes... come from `repo_summary`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RegisteredRepo {
    pub id: RepoId,
    pub name: String,
    pub path: String,
    pub kind: RepoKind,
    pub group_id: Option<GroupId>,
    /// For a linked worktree or a submodule, the repository it belongs to, if it is in the list.
    pub parent_id: Option<RepoId>,
    /// Whether the folder disappeared, or is on a disk that is not mounted.
    pub missing: bool,
    /// False until the user answers `repo_trust`: every command on it fails with
    /// `untrustedRepository`.
    pub trusted: bool,
    /// Milliseconds since the Unix epoch.
    pub last_opened_at: Option<u64>,
    pub last_view: Option<String>,
}

/// Groups and repositories, in the order chosen by the user.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Registry {
    pub groups: Vec<RepoGroup>,
    /// In a single list for all groups: only the relative order inside each group matters.
    pub repositories: Vec<RegisteredRepo>,
    pub open_tabs: Vec<RepoId>,
    pub active_tab: Option<RepoId>,
    /// Paths, for `repo_distrust`. Those of repositories removed from the list stay.
    pub trusted_folders: Vec<String>,
}

/// What identifies a repository found on disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Location {
    pub path: PathBuf,
    pub git_dir: PathBuf,
    pub common_dir: PathBuf,
    pub kind: RepoKind,
}

impl Location {
    /// Without `ask_around`, git is not started in the repository around this one, which is not
    /// trusted: only a submodule in the usual place is then recognised.
    pub async fn of(repo: &Repo, ask_around: bool) -> AppResult<Self> {
        let is_submodule = || async {
            if !ask_around {
                return Ok(Unopened::find(repo.git.cwd())?.is_submodule());
            }
            let output = repo
                .git
                .read("rev-parse")
                .arg("--show-superproject-working-tree")
                .run()
                .await?;
            AppResult::Ok(!output.stdout.is_empty())
        };
        let kind = if repo.info.is_bare {
            RepoKind::Bare
        } else if repo.info.is_linked_worktree {
            RepoKind::LinkedWorktree
        } else if is_submodule().await? {
            RepoKind::Submodule
        } else {
            RepoKind::Normal
        };
        Ok(Self {
            path: canonical(repo.git.cwd())?,
            git_dir: canonical(&repo.git_dir)?,
            common_dir: canonical(&repo.common_dir)?,
            kind,
        })
    }

    /// Finds the repository that contains a path given by the user.
    pub async fn find(git: &Git, path: &Path, ask_around: bool) -> AppResult<Self> {
        let path = if path.is_file() {
            path.parent().unwrap_or(path)
        } else {
            path
        };
        Self::of(&git_core::repo::open(&git.at(path)).await?, ask_around).await
    }
}

/// What the files tell, until git can be asked.
impl From<&Unopened> for Location {
    fn from(found: &Unopened) -> Self {
        Self {
            path: found.path.clone(),
            git_dir: found.git_dir.clone(),
            common_dir: found.common_dir.clone(),
            kind: if found.shape == Shape::Bare {
                RepoKind::Bare
            } else if found.git_dir != found.common_dir {
                RepoKind::LinkedWorktree
            } else if found.is_submodule() {
                RepoKind::Submodule
            } else {
                RepoKind::Normal
            },
        }
    }
}

pub fn untrusted(path: &Path) -> GitError {
    GitError::new(
        GitErrorKind::UntrustedRepository,
        format!("'{}' is not trusted yet", path.display()),
    )
}

/// Without symbolic links, `..` nor differences of case, and without the `\\?\` prefix that git
/// does not understand.
fn canonical(path: &Path) -> AppResult<PathBuf> {
    Ok(dunce::canonicalize(path)?)
}

impl Document for SavedRegistry {
    /// 2 added the trusted folders.
    const VERSION: u64 = 2;

    /// One unreadable repository does not lose the others.
    fn from_json(mut value: Value) -> (Self, Vec<String>) {
        fn items<T: DeserializeOwned>(
            value: &mut Value,
            name: &str,
            problems: &mut Vec<String>,
        ) -> Vec<T> {
            let list = match value.get_mut(name).map(Value::take) {
                Some(Value::Array(list)) => list,
                None if value.is_object() => return Vec::new(),
                _ => {
                    problems.push(format!("'{name}' is not a list"));
                    return Vec::new();
                }
            };
            let mut items = Vec::new();
            for (index, item) in list.into_iter().enumerate() {
                match serde_json::from_value(item) {
                    Ok(item) => items.push(item),
                    Err(error) => problems.push(format!("'{name}[{index}]': {error}")),
                }
            }
            items
        }

        let mut problems = Vec::new();
        let version = value.get("version").and_then(Value::as_u64).unwrap_or(0);
        let active_tab = value.get("activeTab").cloned();
        let mut registry = Self {
            groups: items(&mut value, "groups", &mut problems),
            repositories: items(&mut value, "repositories", &mut problems),
            open_tabs: items(&mut value, "openTabs", &mut problems),
            active_tab: active_tab.and_then(|id| serde_json::from_value(id).ok()),
            trusted: items(&mut value, "trusted", &mut problems),
        };
        if version < 2 {
            // The versions before the question of trust have run git in all of them.
            let known = registry.repositories.iter().map(|repo| TrustedFolder {
                path: repo.path.clone(),
                common_dir: repo.common_dir.clone(),
            });
            registry.trusted = known.collect();
        }
        registry.repair();
        (registry, problems)
    }
}

impl SavedRegistry {
    /// Removes references to what does not exist, and duplicates.
    fn repair(&mut self) {
        fn dedup<T, K: PartialEq + Clone>(list: &mut Vec<T>, key: impl Fn(&T) -> K) {
            let mut seen: Vec<K> = Vec::new();
            list.retain(|item| {
                let key = key(item);
                let is_new = !seen.contains(&key);
                seen.push(key);
                is_new
            });
        }
        dedup(&mut self.groups, |group| group.id.clone());
        dedup(&mut self.repositories, |repo| repo.id.clone());
        dedup(&mut self.open_tabs, Clone::clone);
        dedup(&mut self.trusted, Clone::clone);

        let Self {
            groups,
            repositories,
            open_tabs,
            active_tab,
            trusted: _,
        } = self;
        for repo in repositories.iter_mut() {
            let exists = |id: &GroupId| groups.iter().any(|group| group.id == *id);
            repo.group_id = repo.group_id.take().filter(exists);
        }
        open_tabs.retain(|id| repositories.iter().any(|repo| repo.id == *id));
        *active_tab = active_tab
            .take()
            .filter(|id| open_tabs.contains(id))
            .or_else(|| open_tabs.first().cloned());
    }

    fn repo_mut(&mut self, id: &RepoId) -> AppResult<&mut SavedRepo> {
        let found = self.repositories.iter_mut().find(|repo| repo.id == *id);
        found.ok_or_else(|| not_registered("repository"))
    }

    fn group_mut(&mut self, id: &GroupId) -> AppResult<&mut RepoGroup> {
        let found = self.groups.iter_mut().find(|group| group.id == *id);
        found.ok_or_else(|| not_registered("group"))
    }

    fn check_group(&mut self, id: Option<&GroupId>) -> AppResult<()> {
        id.map_or(Ok(()), |id| self.group_mut(id).map(|_| ()))
    }

    fn view(&self) -> Registry {
        let repositories = self.repositories.iter().map(|repo| RegisteredRepo {
            id: repo.id.clone(),
            name: repo.name.clone().unwrap_or_else(|| default_name(repo)),
            path: repo.path.to_string_lossy().into_owned(),
            kind: repo.kind,
            group_id: repo.group_id.clone(),
            parent_id: self.parent_of(repo),
            missing: !repo.path.is_dir() || !repo.git_dir.is_dir(),
            // Another problem is told by the commands: a question would not solve it.
            trusted: !matches!(self.check(repo), Err(error) if error.is(GitErrorKind::UntrustedRepository)),
            last_opened_at: repo.last_opened_at,
            last_view: repo.last_view.clone(),
        });
        Registry {
            groups: self.groups.clone(),
            repositories: repositories.collect(),
            open_tabs: self.open_tabs.clone(),
            active_tab: self.active_tab.clone(),
            trusted_folders: self
                .trusted
                .iter()
                .map(|folder| folder.path.to_string_lossy().into_owned())
                .collect(),
        }
    }

    fn trusts(&self, found: &Unopened) -> bool {
        self.trusted.iter().any(|folder| folder.covers(found))
    }

    /// Finds a repository of the list on the disk, if it is still there.
    fn find(repo: &SavedRepo) -> Result<Unopened, GitError> {
        let found = Unopened::find(&repo.path)?;
        if found.path != repo.path && found.common_dir != repo.common_dir {
            // The folder is not a repository any more, and a parent is one.
            return Err(GitError::new(
                GitErrorKind::NotARepository,
                format!("'{}' is not a repository any more", repo.path.display()),
            ));
        }
        Ok(found)
    }

    fn check(&self, repo: &SavedRepo) -> Result<Unopened, GitError> {
        let found = Self::find(repo)?;
        if self.trusts(&found) {
            Ok(found)
        } else {
            Err(untrusted(&found.path))
        }
    }

    fn parent_of(&self, repo: &SavedRepo) -> Option<RepoId> {
        let others = self.repositories.iter().filter(|other| other.id != repo.id);
        let parent = match repo.kind {
            RepoKind::Normal | RepoKind::Bare => None,
            RepoKind::LinkedWorktree => others
                .filter(|other| other.kind != RepoKind::LinkedWorktree)
                .find(|other| other.common_dir == repo.common_dir),
            RepoKind::Submodule => others
                .filter(|other| other.kind != RepoKind::Bare && repo.path.starts_with(&other.path))
                .max_by_key(|other| other.path.components().count()),
        };
        parent.map(|parent| parent.id.clone())
    }
}

fn not_registered(what: &str) -> AppError {
    AppError::new(
        AppErrorKind::NotRegistered,
        format!("this {what} is not in the list any more"),
    )
}

fn default_name(repo: &SavedRepo) -> String {
    let name = repo.path.file_name().unwrap_or(repo.path.as_os_str());
    let name = name.to_string_lossy();
    let name = match repo.kind {
        RepoKind::Bare => name.strip_suffix(".git").unwrap_or(&name),
        _ => &name,
    };
    name.to_owned()
}

/// Moves an item before another one, or to the end.
fn move_before<T, K: PartialEq>(
    list: &mut Vec<T>,
    id: &K,
    before: Option<&K>,
    key: impl Fn(&T) -> &K,
) {
    if before == Some(id) {
        return;
    }
    let Some(from) = list.iter().position(|item| key(item) == id) else {
        return;
    };
    let item = list.remove(from);
    let to = before.and_then(|before| list.iter().position(|item| key(item) == before));
    list.insert(to.unwrap_or(list.len()), item);
}

fn clean_name(name: &str) -> AppResult<String> {
    let name = name.trim();
    if name.is_empty() || name.contains(char::is_control) {
        return Err(GitError::invalid("invalid name").into());
    }
    Ok(name.to_owned())
}

/// The registry in use, saved at each change.
pub struct RegistryState {
    store: Store<SavedRegistry>,
    current: Mutex<SavedRegistry>,
}

impl RegistryState {
    pub fn load(store: Store<SavedRegistry>) -> (Self, Option<AppError>) {
        let (registry, problem) = store.load();
        let state = Self {
            store,
            current: Mutex::new(registry),
        };
        (state, problem)
    }

    pub fn view(&self) -> Registry {
        crate::lock(&self.current).view()
    }

    pub fn get(&self, id: &RepoId) -> AppResult<SavedRepo> {
        crate::lock(&self.current).repo_mut(id).cloned()
    }

    pub fn trusts(&self, found: &Unopened) -> bool {
        crate::lock(&self.current).trusts(found)
    }

    /// Finds a repository of the list on the disk. Fails if the user does not trust it.
    pub fn check(&self, id: &RepoId) -> AppResult<Unopened> {
        let mut current = crate::lock(&self.current);
        let repo = current.repo_mut(id)?.clone();
        Ok(current.check(&repo)?)
    }

    /// The same, before the question.
    pub fn find(&self, id: &RepoId) -> AppResult<Unopened> {
        Ok(SavedRegistry::find(&self.get(id)?)?)
    }

    /// Whether git may run in a directory. A trusted repository uses the submodules inside it, as
    /// git does. To open one of them on its own, [`check`](Self::check) is stricter.
    pub fn allows(&self, directory: &Path) -> Result<(), GitError> {
        // Without a repository, git finds nothing to run either.
        let Ok(found) = Unopened::find(directory) else {
            return Ok(());
        };
        let mut around = Some(found.clone());
        while let Some(repo) = around {
            if self.trusts(&repo) {
                return Ok(());
            }
            around = repo.enclosing();
        }
        Err(untrusted(&found.path))
    }

    pub fn trust(&self, found: &Unopened) -> AppResult<()> {
        self.change(|registry| {
            if !registry.trusts(found) {
                registry.trusted.push(TrustedFolder {
                    path: found.path.clone(),
                    common_dir: found.common_dir.clone(),
                });
            }
            Ok(())
        })
    }

    /// Forgets the trust in a folder of the list of the UI, and so in all the worktrees of its
    /// repository. Closes their tabs, and returns the repositories that this concerns.
    pub fn distrust(&self, path: &str) -> AppResult<Vec<RepoId>> {
        self.change(|registry| {
            let refused = |registry: &SavedRegistry| -> Vec<RepoId> {
                let repositories = registry.repositories.iter();
                repositories
                    .filter(|repo| registry.check(repo).is_err())
                    .map(|repo| repo.id.clone())
                    .collect()
            };
            let before = refused(registry);
            let common_dirs: Vec<PathBuf> = registry
                .trusted
                .iter()
                .filter(|folder| folder.path.to_string_lossy() == path)
                .map(|folder| folder.common_dir.clone())
                .collect();
            registry
                .trusted
                .retain(|folder| !common_dirs.contains(&folder.common_dir));
            let mut concerned = refused(registry);
            concerned.retain(|id| !before.contains(id));
            registry.open_tabs.retain(|id| !concerned.contains(id));
            Ok(concerned)
        })
    }

    /// Applies a change and saves it. If saving fails, the change is dropped.
    fn change<T>(&self, change: impl FnOnce(&mut SavedRegistry) -> AppResult<T>) -> AppResult<T> {
        let mut current = crate::lock(&self.current);
        let mut changed = current.clone();
        let value = change(&mut changed)?;
        changed.repair();
        if changed != *current {
            self.store.save(&changed)?;
            *current = changed;
        }
        Ok(value)
    }

    /// Adds a repository, or finds it if it is there already, whatever the path it was added by.
    pub fn add(&self, location: Location, group_id: Option<GroupId>) -> AppResult<RepoId> {
        self.change(|registry| {
            registry.check_group(group_id.as_ref())?;
            // The same path without the same git directory is a repository that was created again.
            let known = registry
                .repositories
                .iter_mut()
                .find(|repo| repo.git_dir == location.git_dir || repo.path == location.path);
            if let Some(known) = known {
                known.path = location.path;
                known.git_dir = location.git_dir;
                known.common_dir = location.common_dir;
                known.kind = location.kind;
                return Ok(known.id.clone());
            }
            let id = RepoId::new();
            registry.repositories.push(SavedRepo {
                id: id.clone(),
                name: None,
                path: location.path,
                git_dir: location.git_dir,
                common_dir: location.common_dir,
                kind: location.kind,
                group_id,
                last_opened_at: None,
                last_view: None,
            });
            Ok(id)
        })
    }

    /// Tells where a repository that moved is now.
    pub fn relocate(&self, id: &RepoId, location: Location) -> AppResult<()> {
        self.change(|registry| {
            let is_taken = registry
                .repositories
                .iter()
                .any(|repo| repo.id != *id && repo.git_dir == location.git_dir);
            if is_taken {
                return Err(GitError::new(
                    GitErrorKind::AlreadyExists,
                    "this repository is already in the list",
                )
                .into());
            }
            let repo = registry.repo_mut(id)?;
            repo.path = location.path;
            repo.git_dir = location.git_dir;
            repo.common_dir = location.common_dir;
            repo.kind = location.kind;
            Ok(())
        })
    }

    pub fn remove(&self, id: &RepoId) -> AppResult<()> {
        self.change(|registry| {
            registry.repositories.retain(|repo| repo.id != *id);
            Ok(())
        })
    }

    /// `None` goes back to the name of the folder.
    pub fn rename(&self, id: &RepoId, name: Option<&str>) -> AppResult<()> {
        let name = name.map(clean_name).transpose()?;
        self.change(|registry| {
            registry.repo_mut(id)?.name = name;
            Ok(())
        })
    }

    pub fn move_repo(
        &self,
        id: &RepoId,
        group_id: Option<GroupId>,
        before: Option<&RepoId>,
    ) -> AppResult<()> {
        self.change(|registry| {
            registry.check_group(group_id.as_ref())?;
            registry.repo_mut(id)?.group_id = group_id;
            move_before(&mut registry.repositories, id, before, |repo| &repo.id);
            Ok(())
        })
    }

    pub fn set_view(&self, id: &RepoId, view: Option<String>) -> AppResult<()> {
        self.change(|registry| {
            registry.repo_mut(id)?.last_view = view;
            Ok(())
        })
    }

    pub fn create_group(&self, name: &str) -> AppResult<RepoGroup> {
        let group = RepoGroup {
            id: GroupId::new(),
            name: clean_name(name)?,
            collapsed: false,
        };
        self.change(|registry| {
            registry.groups.push(group.clone());
            Ok(group)
        })
    }

    pub fn update_group(
        &self,
        id: &GroupId,
        name: Option<&str>,
        collapsed: Option<bool>,
    ) -> AppResult<()> {
        let name = name.map(clean_name).transpose()?;
        self.change(|registry| {
            let group = registry.group_mut(id)?;
            group.name = name.unwrap_or_else(|| group.name.clone());
            group.collapsed = collapsed.unwrap_or(group.collapsed);
            Ok(())
        })
    }

    pub fn move_group(&self, id: &GroupId, before: Option<&GroupId>) -> AppResult<()> {
        self.change(|registry| {
            registry.group_mut(id)?;
            move_before(&mut registry.groups, id, before, |group| &group.id);
            Ok(())
        })
    }

    /// Its repositories stay in the list, without a group.
    pub fn delete_group(&self, id: &GroupId) -> AppResult<()> {
        self.change(|registry| {
            registry.groups.retain(|group| group.id != *id);
            Ok(())
        })
    }

    /// Opens a tab if there is none, and makes it the active one.
    pub fn open_tab(&self, id: &RepoId) -> AppResult<()> {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        self.change(|registry| {
            registry.repo_mut(id)?.last_opened_at = u64::try_from(now.as_millis()).ok();
            if !registry.open_tabs.contains(id) {
                registry.open_tabs.push(id.clone());
            }
            registry.active_tab = Some(id.clone());
            Ok(())
        })
    }

    /// If it was the active one, a neighbour becomes active.
    pub fn close_tab(&self, id: &RepoId) -> AppResult<()> {
        self.change(|registry| {
            let tabs = &mut registry.open_tabs;
            let Some(index) = tabs.iter().position(|tab| tab == id) else {
                return Ok(());
            };
            tabs.remove(index);
            if registry.active_tab.as_ref() == Some(id) {
                let neighbour = tabs.get(index).or_else(|| tabs.last());
                registry.active_tab = neighbour.cloned();
            }
            Ok(())
        })
    }

    pub fn move_tab(&self, id: &RepoId, before: Option<&RepoId>) -> AppResult<()> {
        self.change(|registry| {
            move_before(&mut registry.open_tabs, id, before, |tab| tab);
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use git_core::testkit::Sandbox;

    use super::*;

    fn state(sandbox: &Sandbox) -> RegistryState {
        let store = Store::new(&sandbox.path().join("config"), "repositories.json");
        let (state, problem) = RegistryState::load(store);
        assert_eq!(problem, None);
        state
    }

    async fn add(state: &RegistryState, sandbox: &Sandbox, path: &Path) -> RepoId {
        let git = sandbox.git(sandbox.path()).await;
        let location = Location::find(&git, path, true).await.unwrap();
        state.add(location, None).unwrap()
    }

    fn names(state: &RegistryState) -> Vec<String> {
        let repositories = state.view().repositories.into_iter();
        repositories.map(|repo| repo.name).collect()
    }

    #[tokio::test]
    async fn the_same_repository_by_several_paths() {
        let sandbox = Sandbox::new();
        let state = state(&sandbox);
        let repo = sandbox.repo("été 1");
        repo.commit_file("sub/file.txt", "a\n", "first");
        let id = add(&state, &sandbox, repo.path()).await;
        #[cfg_attr(windows, allow(unused_mut))]
        let mut paths = vec![
            repo.path().join("sub"),
            repo.path().join("sub/file.txt"),
            repo.path().join(".git"),
            repo.path().join("sub/.."),
        ];
        #[cfg(unix)]
        {
            let link = sandbox.path().join("link");
            std::os::unix::fs::symlink(repo.path(), &link).unwrap();
            paths.push(link);
        }
        for path in paths {
            assert_eq!(add(&state, &sandbox, &path).await, id, "{path:?}");
        }
        assert_eq!(names(&state), ["été 1"]);

        let git = sandbox.git(sandbox.path()).await;
        let error = Location::find(&git, &sandbox.home(), true)
            .await
            .unwrap_err();
        assert!(error.is_git(GitErrorKind::NotARepository));
        let missing = sandbox.path().join("missing");
        let error = Location::find(&git, &missing, true).await.unwrap_err();
        assert!(error.is_git(GitErrorKind::DirectoryNotFound));
    }

    #[tokio::test]
    async fn worktrees_submodules_and_bare_repositories() {
        let sandbox = Sandbox::new();
        let state = state(&sandbox);
        let main = sandbox.repo("main");
        main.commit_file("a.txt", "a\n", "first");
        let library = sandbox.repo("library");
        library.commit_file("b.txt", "b\n", "first");
        let bare = sandbox.bare("server.git");
        let url = library.path().to_str().unwrap();
        main.run(&["submodule", "--quiet", "add", url, "lib"]);
        let linked = sandbox.path().join("linked");
        let path = linked.to_str().unwrap();
        main.run(&["worktree", "add", "--quiet", "--detach", path]);

        let main_id = add(&state, &sandbox, main.path()).await;
        let linked_id = add(&state, &sandbox, &linked).await;
        let submodule_id = add(&state, &sandbox, &main.path().join("lib")).await;
        add(&state, &sandbox, bare.path()).await;
        assert_ne!(main_id, linked_id);
        assert_ne!(main_id, submodule_id);

        let repositories = state.view().repositories;
        let summary: Vec<_> = repositories
            .iter()
            .map(|repo| (repo.name.as_str(), repo.kind, repo.parent_id.as_ref()))
            .collect();
        assert_eq!(
            summary,
            [
                ("main", RepoKind::Normal, None),
                ("linked", RepoKind::LinkedWorktree, Some(&main_id)),
                ("lib", RepoKind::Submodule, Some(&main_id)),
                ("server", RepoKind::Bare, None),
            ]
        );
    }

    #[tokio::test]
    async fn missing_folders() {
        let sandbox = Sandbox::new();
        let state = state(&sandbox);
        let repo = sandbox.repo("before");
        let id = add(&state, &sandbox, repo.path()).await;
        state.rename(&id, Some("My name")).unwrap();
        let after = sandbox.path().join("after");
        fs::rename(repo.path(), &after).unwrap();
        assert!(state.view().repositories[0].missing);

        let git = sandbox.git(sandbox.path()).await;
        let location = Location::find(&git, &after, true).await.unwrap();
        state.relocate(&id, location.clone()).unwrap();
        let repo = state.view().repositories.remove(0);
        assert!(!repo.missing);
        assert_eq!(repo.name, "My name");

        let other = sandbox.repo("other");
        let other = add(&state, &sandbox, other.path()).await;
        let error = state.relocate(&other, location).unwrap_err();
        assert!(error.is_git(GitErrorKind::AlreadyExists));
    }

    #[tokio::test]
    async fn order_groups_and_tabs_survive_a_restart() {
        let sandbox = Sandbox::new();
        let state = state(&sandbox);
        let mut ids = Vec::new();
        for name in ["a", "b", "c"] {
            let repo = sandbox.repo(name);
            ids.push(add(&state, &sandbox, repo.path()).await);
        }
        let group = state.create_group("  Work ").unwrap();
        assert_eq!(group.name, "Work");
        assert!(state.create_group(" ").is_err());
        let other = state.create_group("Other").unwrap();
        state.move_group(&other.id, Some(&group.id)).unwrap();
        state.update_group(&group.id, None, Some(true)).unwrap();

        state
            .move_repo(&ids[2], Some(group.id.clone()), Some(&ids[0]))
            .unwrap();
        assert_eq!(names(&state), ["c", "a", "b"]);
        state
            .move_repo(&ids[2], Some(group.id.clone()), None)
            .unwrap();
        state.move_repo(&ids[0], None, Some(&ids[0])).unwrap();
        assert_eq!(names(&state), ["a", "b", "c"]);

        for id in &ids {
            state.open_tab(id).unwrap();
        }
        state.move_tab(&ids[2], Some(&ids[0])).unwrap();
        state.close_tab(&ids[2]).unwrap();
        state.set_view(&ids[0], Some("history".to_owned())).unwrap();
        assert_eq!(state.view().active_tab, Some(ids[0].clone()));

        let again = self::state(&sandbox);
        assert_eq!(again.view(), state.view());
        assert!(again.view().groups[1].collapsed);

        again.delete_group(&group.id).unwrap();
        assert_eq!(again.view().repositories[2].group_id, None);
        again.remove(&ids[0]).unwrap();
        assert_eq!(again.view().open_tabs, [ids[1].clone()]);
        assert_eq!(again.view().active_tab, Some(ids[1].clone()));
        let error = again.open_tab(&ids[0]).unwrap_err();
        assert!(error.is(AppErrorKind::NotRegistered));
    }

    #[test]
    fn one_unreadable_repository_does_not_lose_the_others() {
        let good = serde_json::json!({
            "id": "1", "path": "/a", "gitDir": "/a/.git", "commonDir": "/a/.git", "kind": "normal",
            "groupId": "gone",
        });
        let (registry, problems) = SavedRegistry::from_json(serde_json::json!({
            "repositories": [good, { "id": "2" }, good],
            "openTabs": ["3", "1"],
            "activeTab": "3",
        }));
        assert_eq!(registry.repositories.len(), 1);
        assert_eq!(registry.repositories[0].group_id, None);
        assert_eq!(registry.open_tabs, [RepoId("1".to_owned())]);
        assert_eq!(registry.active_tab, Some(RepoId("1".to_owned())));
        assert_eq!(problems.len(), 1);
    }
}
