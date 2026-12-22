//! Lock files left by a git command that was killed. They would block all the following ones.

use std::{
    collections::BTreeSet,
    fs, io,
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

/// How long to observe a lock, each time, before deciding that nobody uses it.
const PATIENCE: Duration = Duration::from_millis(300);
const ATTEMPTS: usize = 10;

/// The lock files present before a command.
pub struct LockFiles {
    directories: Vec<PathBuf>,
    known: BTreeSet<PathBuf>,
    started: SystemTime,
}

impl LockFiles {
    pub fn find(git_dir: &Path, common_dir: &Path) -> Self {
        let mut directories = vec![git_dir.to_owned()];
        if common_dir != git_dir {
            directories.push(common_dir.to_owned());
        }
        Self {
            known: list(&directories),
            directories,
            started: SystemTime::now(),
        }
    }

    /// Deletes those the command left. A lock can also belong to another git, started from a
    /// terminal, and stay a long time: a commit keeps the index while its message is written. So
    /// nothing is deleted while another git is running there.
    pub async fn remove_new_ones(self) {
        let candidates: Vec<(PathBuf, (SystemTime, u64))> = list(&self.directories)
            .difference(&self.known)
            .filter_map(|path| Some((path.clone(), stamp(path).ok()?)))
            // File systems have times less precise than the clock.
            .filter(|(_, (time, _))| *time + Duration::from_secs(2) >= self.started)
            .collect();
        if candidates.is_empty() {
            return;
        }
        for _ in 0..ATTEMPTS {
            tokio::time::sleep(PATIENCE).await;
            if is_git_running(&self.directories) {
                // Possibly one of our reads, which does not last.
                continue;
            }
            for (path, before) in candidates {
                if stamp(&path).is_ok_and(|now| now == before) {
                    let _ = fs::remove_file(path);
                }
            }
            return;
        }
    }
}

/// Whether a git process may be working on this repository.
#[cfg(target_os = "linux")]
fn is_git_running(directories: &[PathBuf]) -> bool {
    // The worktree usually contains the git directory.
    let roots: Vec<&Path> = directories
        .iter()
        .map(|directory| match directory.ends_with(".git") {
            true => directory.parent().unwrap_or(directory),
            false => directory,
        })
        .collect();
    let Ok(processes) = fs::read_dir("/proc") else {
        return true;
    };
    processes.flatten().any(|process| {
        let name = fs::read_to_string(process.path().join("comm")).unwrap_or_default();
        // Not readable for the processes of other users.
        let is_here = || {
            fs::read_link(process.path().join("cwd"))
                .is_ok_and(|cwd| roots.iter().any(|root| cwd.starts_with(root)))
        };
        name.starts_with("git") && is_here()
    })
}

/// Whether any git process is running: Windows does not tell where.
#[cfg(windows)]
#[allow(unsafe_code)]
fn is_git_running(_: &[PathBuf]) -> bool {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, INVALID_HANDLE_VALUE},
        System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
            TH32CS_SNAPPROCESS,
        },
    };
    let is_git = |entry: &PROCESSENTRY32W| {
        let name = &entry.szExeFile;
        let end = name
            .iter()
            .position(|unit| *unit == 0)
            .unwrap_or(name.len());
        let name = String::from_utf16_lossy(&name[..end]).to_lowercase();
        name.starts_with("git") && name.ends_with(".exe")
    };
    // SAFETY: the snapshot handle is checked, and closed once. The entry is plain data, with its
    // size set as the functions require.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return true;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snapshot, &raw mut entry) != 0;
        let mut found = false;
        while more && !found {
            found = is_git(&entry);
            more = Process32NextW(snapshot, &raw mut entry) != 0;
        }
        CloseHandle(snapshot);
        found
    }
}

/// Better a lock too many than one missing.
#[cfg(not(any(target_os = "linux", windows)))]
fn is_git_running(_: &[PathBuf]) -> bool {
    true
}

fn stamp(path: &Path) -> io::Result<(SystemTime, u64)> {
    let data = path.metadata()?;
    Ok((data.modified()?, data.len()))
}

/// Locks of the index, HEAD, the configuration, packed refs, and refs.
fn list(directories: &[PathBuf]) -> BTreeSet<PathBuf> {
    fn visit(directory: &Path, recursive: bool, found: &mut BTreeSet<PathBuf>) {
        for entry in fs::read_dir(directory).into_iter().flatten().flatten() {
            let path = entry.path();
            if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                if recursive {
                    visit(&path, true, found);
                }
            } else if path
                .extension()
                .is_some_and(|extension| extension == "lock")
            {
                found.insert(path);
            }
        }
    }
    let mut found = BTreeSet::new();
    for directory in directories {
        visit(directory, false, &mut found);
        visit(&directory.join("refs"), true, &mut found);
        visit(&directory.join("reftable"), false, &mut found);
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_new_and_quiet_locks_are_removed() {
        let directory = tempfile::tempdir().unwrap();
        let path = |name: &str| directory.path().join(name);
        fs::create_dir_all(path("refs/heads")).unwrap();
        fs::write(path("config.lock"), "someone else").unwrap();
        let locks = LockFiles::find(directory.path(), directory.path());
        for name in ["index.lock", "refs/heads/main.lock", "HEAD.lock"] {
            fs::write(path(name), "").unwrap();
        }
        fs::write(path("index"), "").unwrap();
        let removal = tokio::spawn(locks.remove_new_ones());
        tokio::time::sleep(Duration::from_millis(100)).await;
        fs::write(path("HEAD.lock"), "still in use").unwrap();
        removal.await.unwrap();

        assert!(path("config.lock").exists());
        assert!(path("HEAD.lock").exists());
        assert!(path("index").exists());
        assert!(!path("index.lock").exists());
        assert!(!path("refs/heads/main.lock").exists());
    }
}
