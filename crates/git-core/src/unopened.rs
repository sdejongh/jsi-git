//! What can be told about a repository without running git in it.
//!
//! Git runs programs that the configuration of a repository names. Before the user trusts a folder,
//! everything about it comes from here: files are read as data, and nothing is started.

use std::{
    env, fs,
    io::Read,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    config::{mask_value, runs_program},
    error::{GitError, GitErrorKind, Result},
    path::os_string_from_bytes,
};

/// Files of git that hold one path, such as `commondir`.
const MAX_PATH_FILE: u64 = 64 * 1024;
const MAX_CONFIG_FILE: u64 = 1024 * 1024;
/// Per folder of hooks, and for the settings of a repository.
const MAX_ITEMS: usize = 100;
const MAX_SUBMODULES: usize = 50;
const MAX_TEXT: usize = 300;

/// Where a repository is, as its files tell. All paths are canonical.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Unopened {
    /// The folder with `.git`, or the git directory of a bare repository.
    pub path: PathBuf,
    /// Private to this worktree when it is a linked one.
    pub git_dir: PathBuf,
    /// Shared by all worktrees.
    pub common_dir: PathBuf,
    pub shape: Shape,
}

/// How the folder and the repository are tied. What a folder claims about itself is not enough: a
/// `.git` file can name any repository of the computer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shape {
    /// The repository is in the folder.
    Main,
    Bare,
    /// The repository also knows this worktree.
    Linked,
    /// The folder names a repository that is elsewhere, as those of submodules do.
    Elsewhere,
}

impl Unopened {
    /// Finds the repository that contains a path, as git would.
    pub fn find(path: &Path) -> Result<Self> {
        let start = canonical(path)?;
        let start = if start.is_file() {
            start.parent().unwrap_or(&start).to_owned()
        } else {
            start
        };
        for directory in start.ancestors() {
            if let Some(found) = Self::at(directory)? {
                return Ok(found);
            }
        }
        Err(GitError::new(
            GitErrorKind::NotARepository,
            format!("'{}' is not in a git repository", path.display()),
        ))
    }

    /// The repository around this one, if there is one: that of a submodule, for example.
    pub fn enclosing(&self) -> Option<Self> {
        Self::find(self.path.parent()?).ok()
    }

    /// Whether this is a submodule whose repository is inside the one around it.
    pub fn is_submodule(&self) -> bool {
        self.shape == Shape::Elsewhere
            && self.enclosing().is_some_and(|around| {
                [around.common_dir, around.git_dir]
                    .iter()
                    .any(|place| self.common_dir.starts_with(place.join("modules")))
            })
    }

    /// The repository of this very folder, which is canonical.
    fn at(directory: &Path) -> Result<Option<Self>> {
        let dot_git = directory.join(".git");
        if dot_git.is_file() {
            // Git does not look further either when this file is wrong.
            let git_dir = read_path(&dot_git, "gitdir: ")
                .and_then(|target| canonical(&directory.join(target)).ok())
                .filter(|git_dir| common_dir(git_dir).is_some())
                .ok_or_else(|| {
                    GitError::new(
                        GitErrorKind::NotARepository,
                        format!("'{}' does not lead to a repository", dot_git.display()),
                    )
                })?;
            return Ok(Self::of(directory, git_dir));
        }
        if dot_git.is_dir() {
            let git_dir = canonical(&dot_git)?;
            if common_dir(&git_dir).is_some() {
                return Ok(Self::of(directory, git_dir));
            }
        }
        if common_dir(directory).is_none() {
            return Ok(None);
        }
        // Inside `.git`, which users do select in file dialogs.
        if directory.file_name().is_some_and(|name| name == ".git")
            && let Some(parent) = directory.parent()
        {
            return Ok(Self::of(parent, directory.to_owned()));
        }
        Ok(Self::of(directory, directory.to_owned()))
    }

    fn of(path: &Path, git_dir: PathBuf) -> Option<Self> {
        let common_dir = common_dir(&git_dir)?;
        let own = path.join(".git");
        let shape = if git_dir != common_dir {
            let is_known = git_dir.parent() == Some(&common_dir.join("worktrees"))
                && read_path(&git_dir.join("gitdir"), "")
                    .and_then(|back| canonical(&git_dir.join(back)).ok())
                    .is_some_and(|back| back == own);
            if is_known {
                Shape::Linked
            } else {
                Shape::Elsewhere
            }
        } else if git_dir == own {
            Shape::Main
        } else if git_dir == path {
            Shape::Bare
        } else {
            Shape::Elsewhere
        };
        Some(Self {
            path: path.to_owned(),
            git_dir,
            common_dir,
            shape,
        })
    }
}

/// Whether something of git is in this folder already, even if it cannot be used.
pub fn is_occupied(directory: &Path) -> bool {
    directory.join(".git").symlink_metadata().is_ok() || common_dir(directory).is_some()
}

fn canonical(path: &Path) -> Result<PathBuf> {
    dunce::canonicalize(path).map_err(|error| {
        let kind = match error.kind() {
            std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory => {
                GitErrorKind::DirectoryNotFound
            }
            std::io::ErrorKind::PermissionDenied => GitErrorKind::PermissionDenied,
            _ => GitErrorKind::Io,
        };
        GitError::new(kind, format!("'{}': {error}", path.display()))
    })
}

/// If this is a git directory, the one shared by its worktrees.
fn common_dir(git_dir: &Path) -> Option<PathBuf> {
    // It can be a symbolic link to a branch that does not exist yet.
    git_dir.join("HEAD").symlink_metadata().ok()?;
    let common = match read_path(&git_dir.join("commondir"), "") {
        Some(common) => canonical(&git_dir.join(common)).ok()?,
        None => git_dir.to_owned(),
    };
    (common.join("objects").is_dir() && common.join("refs").is_dir()).then_some(common)
}

fn read_path(file: &Path, prefix: &str) -> Option<PathBuf> {
    let content = read_file(file, MAX_PATH_FILE)?;
    let mut path = content.strip_prefix(prefix.as_bytes())?;
    while let [start @ .., b'\n' | b'\r'] = path {
        path = start;
    }
    if path.is_empty() {
        return None;
    }
    os_string_from_bytes(path.to_vec()).ok().map(PathBuf::from)
}

/// `None` if it cannot be read, is too large, or is not a regular file: a pipe would never end.
fn read_file(file: &Path, limit: u64) -> Option<Vec<u8>> {
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut content = Vec::new();
    let mut start = fs::File::open(file).ok()?.take(limit + 1);
    start.read_to_end(&mut content).ok()?;
    (content.len() as u64 <= limit).then_some(content)
}

/// What git could start in a repository, as far as its files tell. The settings of the user, and
/// the files that the configuration includes, are not looked at.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RepoPrograms {
    pub hooks: Vec<ActiveHook>,
    pub settings: Vec<ProgramSetting>,
    /// Whether the configuration includes other files, which can name more programs.
    pub includes_files: bool,
    /// Whether something could not be read, or was too long to be shown.
    pub is_incomplete: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ActiveHook {
    pub name: String,
    /// The submodule it is in. `None` for the repository itself.
    pub submodule: Option<String>,
}

/// A setting that git runs as a program.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ProgramSetting {
    pub key: String,
    /// Masked if it is a secret, and cut if it is long.
    pub value: String,
    pub submodule: Option<String>,
}

/// Reads what git could start in a repository and in the submodules inside it.
pub fn programs(repo: &Unopened) -> RepoPrograms {
    let mut programs = RepoPrograms::default();
    programs.read(
        &repo.common_dir,
        Some(&repo.git_dir),
        Some(&repo.path),
        None,
    );
    // A linked worktree has its own submodules.
    let mut places = vec![&repo.common_dir, &repo.git_dir];
    places.dedup();
    for place in places {
        let modules = place.join("modules");
        let mut submodules = Vec::new();
        programs.is_incomplete |= !find_modules(&modules, 6, &mut submodules);
        for git_dir in submodules {
            let name = git_dir.strip_prefix(&modules).unwrap_or(&git_dir);
            // As git writes it, on Windows too.
            let name: Vec<_> = name.iter().map(|part| part.to_string_lossy()).collect();
            let name = shown(&name.join("/"));
            programs.read(&git_dir, None, None, Some(&name));
        }
    }
    programs
}

/// Tells whether all of them were found.
fn find_modules(directory: &Path, depth: usize, found: &mut Vec<PathBuf>) -> bool {
    let Ok(entries) = fs::read_dir(directory) else {
        return !directory.exists();
    };
    let mut is_complete = true;
    for entry in entries.flatten() {
        // Does not follow symbolic links, which could loop.
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        if depth == 0 || found.len() == MAX_SUBMODULES {
            return false;
        }
        let path = entry.path();
        let inside = if common_dir(&path).is_some() {
            let modules = path.join("modules");
            found.push(path);
            modules
        } else {
            // The name of a submodule can contain slashes.
            path
        };
        is_complete &= find_modules(&inside, depth - 1, found);
    }
    is_complete
}

impl RepoPrograms {
    fn read(
        &mut self,
        common_dir: &Path,
        git_dir: Option<&Path>,
        root: Option<&Path>,
        submodule: Option<&str>,
    ) {
        let mut files = vec![
            common_dir.join("config"),
            common_dir.join("config.worktree"),
        ];
        files.extend(
            git_dir
                .filter(|git_dir| *git_dir != common_dir)
                .map(|git_dir| git_dir.join("config.worktree")),
        );
        let submodule = submodule.map(str::to_owned);
        let mut folders = vec![common_dir.join("hooks")];
        let mut count = 0;
        for file in files {
            if file.symlink_metadata().is_err() {
                continue;
            }
            let Some(content) = read_file(&file, MAX_CONFIG_FILE) else {
                self.is_incomplete = true;
                continue;
            };
            for (key, value) in settings(&String::from_utf8_lossy(&content)) {
                let name = key.to_ascii_lowercase();
                self.includes_files |= name == "include.path" || name.starts_with("includeif.");
                if name == "core.hookspath" {
                    match hooks_folder(&value, root) {
                        Some(folder) => folders.push(folder),
                        None => self.is_incomplete = true,
                    }
                }
                if value.is_empty() || !runs_program(&key, &value) {
                    continue;
                }
                count += 1;
                if count > MAX_ITEMS {
                    self.is_incomplete = true;
                    break;
                }
                self.settings.push(ProgramSetting {
                    value: shown(&mask_value(&key, &value)),
                    key: shown(&key),
                    submodule: submodule.clone(),
                });
            }
        }
        for folder in folders {
            let mut names = hooks(&folder);
            if names.len() > MAX_ITEMS {
                self.is_incomplete = true;
                names.truncate(MAX_ITEMS);
            }
            self.hooks.extend(names.into_iter().map(|name| ActiveHook {
                name,
                submodule: submodule.clone(),
            }));
        }
    }
}

fn hooks_folder(value: &str, root: Option<&Path>) -> Option<PathBuf> {
    if let Some(rest) = value.strip_prefix("~/") {
        let home = env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })?;
        return Some(Path::new(&home).join(rest));
    }
    let path = Path::new(value);
    if path.is_absolute() {
        Some(path.to_owned())
    } else {
        Some(root?.join(path))
    }
}

/// The files that are not the examples of git, sorted.
fn hooks(folder: &Path) -> Vec<String> {
    let entries = fs::read_dir(folder).into_iter().flatten().flatten();
    let mut names: Vec<String> = entries
        .filter(|entry| entry.path().is_file())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| !name.ends_with(".sample"))
        .take(MAX_ITEMS + 1)
        .map(|name| shown(&name))
        .collect();
    names.sort();
    names
}

/// The keys and the values of a configuration file, at best: this is only to inform the user.
fn settings(content: &str) -> Vec<(String, String)> {
    let mut found = Vec::new();
    let mut section = String::new();
    let content = content.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let mut lines = content.split('\n');
    while let Some(line) = lines.next() {
        let mut line = line.trim_start().to_owned();
        if line.starts_with('[') {
            let Some((name, rest)) = header(&line) else {
                continue;
            };
            section = name;
            // A setting can follow on the same line.
            line = rest.trim_start().to_owned();
        }
        if line.is_empty() || line.starts_with(['#', ';']) {
            continue;
        }
        // An odd number of backslashes at the end continues the line.
        while line.chars().rev().take_while(|char| *char == '\\').count() % 2 == 1 {
            line.pop();
            match lines.next() {
                Some(next) => line.push_str(next),
                None => break,
            }
        }
        let (name, text) = line.split_once('=').unwrap_or((&line, ""));
        let name = name.split(['#', ';']).next().unwrap_or_default().trim();
        found.push((format!("{section}.{name}"), value(text)));
    }
    found
}

/// `[section "subsection"]` as `section.subsection`, and what follows it.
fn header(line: &str) -> Option<(String, &str)> {
    let mut name = String::new();
    let mut quoted = false;
    let mut chars = line.char_indices().skip(1);
    while let Some((index, char)) = chars.next() {
        match char {
            '"' => {
                if !quoted {
                    name.push('.');
                }
                quoted = !quoted;
            }
            '\\' if quoted => name.extend(chars.next().map(|(_, char)| char)),
            ']' if !quoted => return Some((name, &line[index + 1..])),
            char if char.is_whitespace() && !quoted => {}
            char => name.push(char),
        }
    }
    None
}

fn value(text: &str) -> String {
    let mut value = String::new();
    let mut quoted = false;
    // Spaces count only if something follows them.
    let mut kept = 0;
    let mut chars = text.trim_start().chars();
    while let Some(char) = chars.next() {
        match char {
            '"' => quoted = !quoted,
            '#' | ';' if !quoted => break,
            '\\' => match chars.next() {
                Some('n') => value.push('\n'),
                Some('t') => value.push('\t'),
                Some(char) => value.push(char),
                None => {}
            },
            char => value.push(char),
        }
        if quoted || !char.is_whitespace() {
            kept = value.len();
        }
    }
    value.truncate(kept);
    value
}

/// Written by others: it must not be able to look like something else, nor to hide its end.
fn shown(text: &str) -> String {
    let is_deceptive = |char: char| {
        char.is_control()
            || matches!(char, '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
    };
    let mut shown: String = text
        .chars()
        .take(MAX_TEXT)
        .map(|char| if is_deceptive(char) { '\u{fffd}' } else { char })
        .collect();
    if text.chars().nth(MAX_TEXT).is_some() {
        shown.push('…');
    }
    shown
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_settings_at_best() {
        let content = "\u{feff}; comment\n[core]\n\tbare = false\r\n\tfsmonitor = \"./watch me\" ; why\n\
            [filter \"a.b\\\"c\"] clean = sed \\\n  s/a/b/ \n[alias]\n\tst = status # !no\n\tx = \"!sh # -c\"\n\
            [Include]\n\tpath = ../other\n[broken\n[merge \"ours\"]\ndriver\n";
        let found = settings(content);
        let found: Vec<_> = found
            .iter()
            .map(|(key, value)| (key.as_str(), value.as_str()))
            .collect();
        assert_eq!(
            found,
            [
                ("core.bare", "false"),
                ("core.fsmonitor", "./watch me"),
                ("filter.a.b\"c.clean", "sed   s/a/b/"),
                ("alias.st", "status"),
                ("alias.x", "!sh # -c"),
                ("Include.path", "../other"),
                ("merge.ours.driver", ""),
            ]
        );
    }

    #[test]
    fn text_of_others_cannot_deceive() {
        assert_eq!(shown("a\n\u{202e}b"), "a\u{fffd}\u{fffd}b");
        assert_eq!(shown(&"é".repeat(301)).chars().count(), 301);
    }
}
