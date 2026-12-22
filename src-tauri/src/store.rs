//! JSON files of the app: written atomically, and never lost when they cannot be read.

use std::{
    fs,
    io::{self, Write},
    marker::PhantomData,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::Serialize;
use serde_json::Value;

use crate::error::{AppError, AppErrorKind, AppResult};

/// Number of unreadable files to keep.
const MAX_BACKUPS: usize = 5;

/// A type saved in a file of its own.
pub trait Document: Serialize + Default {
    /// Goes up when an older version of the app would misread the file.
    const VERSION: u64;

    /// Reads what can be read, and tells what could not. `value` can come from any older version.
    fn from_json(value: Value) -> (Self, Vec<String>);
}

pub struct Store<T> {
    path: PathBuf,
    _type: PhantomData<fn() -> T>,
}

impl<T: Document> Store<T> {
    pub fn new(directory: &Path, name: &str) -> Self {
        Self {
            path: directory.join(name),
            _type: PhantomData,
        }
    }

    /// Reads the file. A problem is reported along with the value to use, because the app must
    /// start anyway. The file is then copied, before a save replaces it.
    pub fn load(&self) -> (T, Option<AppError>) {
        let content = match fs::read(&self.path) {
            Ok(content) => content,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return (T::default(), None),
            Err(error) => return (T::default(), Some(self.problem(&error))),
        };
        let (value, reason) = match serde_json::from_slice::<Value>(&content) {
            Err(error) => (T::default(), error.to_string()),
            Ok(json) => {
                let version = json.get("version").and_then(Value::as_u64).unwrap_or(0);
                let (value, problems) = T::from_json(json);
                if version > T::VERSION {
                    let reason = "it was saved by a more recent version of the app";
                    (value, reason.to_owned())
                } else if problems.is_empty() {
                    return (value, None);
                } else {
                    (value, problems.join("; "))
                }
            }
        };
        let mut problem = self.problem(&reason);
        match self.back_up(&content) {
            Ok(backup) => {
                problem.message += &format!(". A copy is kept in '{}'", backup.display());
            }
            Err(error) => problem.message += &format!(". It could not be copied: {error}"),
        }
        (value, Some(problem))
    }

    pub fn save(&self, value: &T) -> AppResult<()> {
        let mut json = serde_json::to_value(value).map_err(|error| self.problem(&error))?;
        if let Some(object) = json.as_object_mut() {
            object.insert("version".to_owned(), T::VERSION.into());
        }
        let text = serde_json::to_vec_pretty(&json).map_err(|error| self.problem(&error))?;
        write_atomically(&self.path, &text).map_err(|error| self.problem(&error))
    }

    fn problem(&self, reason: &dyn std::fmt::Display) -> AppError {
        AppError::new(
            AppErrorKind::Storage,
            format!("cannot use '{}': {reason}", self.path.display()),
        )
    }

    fn back_up(&self, content: &[u8]) -> io::Result<PathBuf> {
        let name = self.path.file_name().unwrap_or_default().to_string_lossy();
        let prefix = format!("{name}.unreadable-");
        let now = SystemTime::now().duration_since(UNIX_EPOCH);
        let backup = self.path.with_file_name(format!(
            "{prefix}{:014}",
            now.unwrap_or_default().as_millis()
        ));
        write_atomically(&backup, content)?;

        let directory = self.path.parent().unwrap_or(Path::new("."));
        let mut backups: Vec<PathBuf> = fs::read_dir(directory)?
            .flatten()
            .filter(|entry| entry.file_name().to_string_lossy().starts_with(&prefix))
            .map(|entry| entry.path())
            .collect();
        backups.sort();
        for old in backups.iter().rev().skip(MAX_BACKUPS) {
            let _ = fs::remove_file(old);
        }
        Ok(backup)
    }
}

/// Writes a file next to its place then renames it, so that a crash leaves either the old content
/// or the new one. Only the user can read it.
pub fn write_atomically(path: &Path, content: &[u8]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut temporary = path.as_os_str().to_owned();
    temporary.push(".tmp");
    let temporary = PathBuf::from(temporary);
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&temporary)?;
    file.write_all(content)?;
    file.sync_all()?;
    drop(file);

    // On Windows, an antivirus or an indexer can hold the file for a moment.
    let mut attempts = if cfg!(windows) { 10 } else { 1 };
    loop {
        attempts -= 1;
        match fs::rename(&temporary, path) {
            Err(error) if attempts > 0 && error.kind() == io::ErrorKind::PermissionDenied => {
                std::thread::sleep(Duration::from_millis(50));
            }
            result => return result,
        }
    }
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;

    use super::*;

    #[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
    struct Note {
        text: String,
    }

    impl Document for Note {
        const VERSION: u64 = 2;
        fn from_json(value: Value) -> (Self, Vec<String>) {
            match serde_json::from_value(value) {
                Ok(note) => (note, Vec::new()),
                Err(error) => (Self::default(), vec![error.to_string()]),
            }
        }
    }

    fn backups(directory: &Path) -> Vec<String> {
        let mut found: Vec<String> = fs::read_dir(directory)
            .unwrap()
            .flatten()
            .filter(|entry| entry.file_name().to_string_lossy().contains("unreadable"))
            .map(|entry| fs::read_to_string(entry.path()).unwrap())
            .collect();
        found.sort();
        found
    }

    #[test]
    fn round_trip() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::<Note>::new(&directory.path().join("new"), "note.json");
        assert_eq!(store.load(), (Note::default(), None));
        let note = Note {
            text: "é".to_owned(),
        };
        store.save(&note).unwrap();
        assert_eq!(store.load(), (note, None));
        let names = fs::read_dir(directory.path().join("new")).unwrap().count();
        assert_eq!(names, 1, "no temporary file is left");
    }

    #[test]
    fn unreadable_files_are_kept() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::<Note>::new(directory.path(), "note.json");
        for content in ["{ \"text\": \"hal", "", "[]"] {
            fs::write(directory.path().join("note.json"), content).unwrap();
            let (note, problem) = store.load();
            assert_eq!(note, Note::default());
            assert!(problem.unwrap().is(AppErrorKind::Storage));
            std::thread::sleep(Duration::from_millis(2));
        }
        store.save(&Note::default()).unwrap();
        assert_eq!(backups(directory.path()), ["", "[]", "{ \"text\": \"hal"]);
        for _ in 0..10 {
            fs::write(directory.path().join("note.json"), "x").unwrap();
            store.load();
            std::thread::sleep(Duration::from_millis(2));
        }
        assert_eq!(backups(directory.path()).len(), MAX_BACKUPS);
    }

    #[test]
    fn files_of_a_later_version_are_kept() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::<Note>::new(directory.path(), "note.json");
        let content = r#"{"version": 3, "text": "a", "new": 1}"#;
        fs::write(directory.path().join("note.json"), content).unwrap();
        let (note, problem) = store.load();
        assert_eq!(note.text, "a");
        assert!(problem.is_some());
        store.save(&note).unwrap();
        assert_eq!(backups(directory.path()), [content]);
        assert_eq!(store.load().1, None);
    }
}
