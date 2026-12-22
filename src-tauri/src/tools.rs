//! Starting the other programs of the user: terminal, text editor, file manager, browser.

use std::{
    env,
    ffi::OsString,
    path::{Path, PathBuf},
    process::Stdio,
};

use serde::Serialize;
use ts_rs::TS;

use crate::{
    error::{AppError, AppErrorKind, AppResult},
    settings::ToolCommand,
};

/// A program found on this computer, to choose from in the settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct InstalledTool {
    /// Its own name, the same in every language.
    pub name: String,
    pub command: ToolCommand,
}

/// The first one is used when nothing is chosen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct InstalledTools {
    pub editors: Vec<InstalledTool>,
}

/// Name, program and arguments.
type Known = (&'static str, &'static str, &'static [&'static str]);

/// Those that open a folder come first: that is what is asked for most often. Only programs with a
/// window: `$EDITOR` is usually one that needs a terminal.
const EDITORS: &[Known] = &[
    ("Visual Studio Code", "code", &[]),
    ("VSCodium", "codium", &[]),
    ("Cursor", "cursor", &[]),
    ("Zed", "zed", &[]),
    ("Zed", "zeditor", &[]),
    ("Sublime Text", "subl", &[]),
    ("IntelliJ IDEA", "idea", &[]),
    ("PyCharm", "pycharm", &[]),
    ("WebStorm", "webstorm", &[]),
    ("PhpStorm", "phpstorm", &[]),
    ("CLion", "clion", &[]),
    ("GoLand", "goland", &[]),
    ("Rider", "rider", &[]),
    ("RustRover", "rustrover", &[]),
    ("Kate", "kate", &[]),
    ("GNOME Text Editor", "gnome-text-editor", &[]),
    ("gedit", "gedit", &[]),
    ("Mousepad", "mousepad", &[]),
    ("Notepad++", "notepad++", &[]),
];

/// Opens a terminal in a directory.
pub fn open_terminal(directory: &Path, configured: Option<&ToolCommand>) -> AppResult<()> {
    if let Some(command) = configured {
        return start(command, directory, directory);
    }
    // They all open in the current directory.
    let candidates: &[(&str, &[&str])] = if cfg!(windows) {
        &[
            ("wt.exe", &["-d", "."]),
            ("pwsh.exe", &[]),
            ("powershell.exe", &[]),
        ]
    } else {
        &[
            ("xdg-terminal-exec", &[]),
            ("x-terminal-emulator", &[]),
            ("ptyxis", &["--new-window", "--working-directory=."]),
            ("gnome-terminal", &["--working-directory=."]),
            ("kgx", &["--working-directory=."]),
            ("konsole", &["--workdir", "."]),
            ("xfce4-terminal", &["--working-directory=."]),
            ("kitty", &[]),
            ("alacritty", &[]),
            ("wezterm", &["start", "--cwd", "."]),
            ("foot", &[]),
            ("xterm", &[]),
        ]
    };
    for (program, args) in candidates {
        if let Some(program) = find_program(program) {
            let args = args.iter().map(|arg| {
                // Those that hand over to a running instance need the full path.
                match arg.strip_suffix('.') {
                    Some(option) => {
                        let mut arg = OsString::from(option);
                        arg.push(directory);
                        arg
                    }
                    None => OsString::from(arg),
                }
            });
            return spawn(&program, args, directory);
        }
    }
    Err(not_found("no terminal was found"))
}

/// The known programs which are installed.
pub fn installed() -> InstalledTools {
    let mut editors: Vec<InstalledTool> = Vec::new();
    for (name, program, args) in EDITORS {
        let is_new = editors.iter().all(|editor| editor.name != *name);
        if is_new && find_program(program).is_some() {
            editors.push(InstalledTool {
                name: (*name).to_owned(),
                command: ToolCommand {
                    program: (*program).to_owned(),
                    args: args.iter().map(|arg| (*arg).to_owned()).collect(),
                },
            });
        }
    }
    InstalledTools { editors }
}

/// Opens a file or a directory in the editor of the settings, or else in the first one found.
pub fn open_editor(path: &Path, configured: Option<&ToolCommand>) -> AppResult<()> {
    let found;
    let command = match configured {
        Some(command) => command,
        None => {
            found = installed().editors.into_iter().next();
            let tool = found.as_ref();
            &tool
                .ok_or_else(|| not_found("no text editor was found"))?
                .command
        }
    };
    let directory = if path.is_dir() {
        path
    } else {
        path.parent().unwrap_or(path)
    };
    start(command, path, directory)
}

fn start(command: &ToolCommand, path: &Path, directory: &Path) -> AppResult<()> {
    let program = find_program(&command.program)
        .ok_or_else(|| not_found(&format!("'{}' was not found", command.program)))?;
    spawn(&program, arguments(command, path), directory)
}

fn arguments(command: &ToolCommand, path: &Path) -> Vec<OsString> {
    const PLACEHOLDER: &str = "{path}";
    let mut has_path = false;
    let mut args: Vec<OsString> = command
        .args
        .iter()
        .map(|arg| {
            let mut parts = arg.split(PLACEHOLDER);
            let mut out = OsString::from(parts.next().unwrap_or_default());
            for part in parts {
                has_path = true;
                out.push(path);
                out.push(part);
            }
            out
        })
        .collect();
    if !has_path {
        args.push(path.into());
    }
    args
}

/// Where programs are besides `PATH`. An application started from the desktop does not read the
/// configuration of the shell, where the installers of these ones add their directory.
fn other_directories() -> Vec<PathBuf> {
    let mut directories = Vec::new();
    if cfg!(windows) {
        if let Some(local) = env::var_os("LOCALAPPDATA").map(PathBuf::from) {
            directories.push(local.join("JetBrains/Toolbox/scripts"));
        }
        for variable in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(programs) = env::var_os(variable).map(PathBuf::from) {
                directories.push(programs.join("Notepad++"));
                directories.push(programs.join("Sublime Text"));
            }
        }
    } else if let Some(home) = env::home_dir() {
        directories.push(home.join(".local/bin"));
        directories.push(home.join(".local/share/JetBrains/Toolbox/scripts"));
    }
    directories
}

/// Finds a program in `PATH` or in the usual places, unless the name is already a path.
fn find_program(name: &str) -> Option<PathBuf> {
    let name = Path::new(name);
    if name.is_absolute() {
        return name.is_file().then(|| name.to_owned());
    }
    // A relative path would depend on the current directory.
    if name.components().count() != 1 {
        return None;
    }
    let extensions: &[&str] = if cfg!(windows) {
        &["", "exe", "cmd", "bat"]
    } else {
        &[""]
    };
    env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .chain(other_directories())
        .filter(|directory| directory.is_absolute())
        .flat_map(|directory| {
            extensions.iter().map(move |extension| {
                let path = directory.join(name);
                match (extension.is_empty(), path.extension()) {
                    (false, None) => path.with_extension(extension),
                    _ => path,
                }
            })
        })
        .find(|path| path.is_file())
}

fn spawn(
    program: &Path,
    args: impl IntoIterator<Item = OsString>,
    directory: &Path,
) -> AppResult<()> {
    #[allow(clippy::disallowed_methods)] // Not git, and it outlives the app.
    let mut command = tokio::process::Command::new(program);
    git_core::runner::strip_appimage(&mut command);
    command
        .args(args)
        .current_dir(directory)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(unix)]
    command.process_group(0);
    let mut child = command.spawn().map_err(|error| {
        AppError::new(
            AppErrorKind::ToolFailed,
            format!("cannot start '{}': {error}", program.display()),
        )
    })?;
    // So that it does not stay as a zombie.
    tokio::spawn(async move {
        let _ = child.wait().await;
    });
    Ok(())
}

fn not_found(message: &str) -> AppError {
    AppError::new(AppErrorKind::ToolNotFound, message)
}

/// Only what a browser opens: a link can come from a remote repository, and other schemes start
/// other programs.
pub fn check_url(url: &str) -> AppResult<()> {
    let lower = url.to_ascii_lowercase();
    let is_web = lower.starts_with("https://") || lower.starts_with("http://");
    if !is_web || url.contains(|c: char| c.is_control() || c.is_whitespace()) {
        return Err(git_core::GitError::invalid("this is not a web address").into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn placeholders() {
        let command = |args: &[&str]| ToolCommand {
            program: "code".to_owned(),
            args: args.iter().map(|arg| (*arg).to_owned()).collect(),
        };
        let path = Path::new("/a b");
        assert_eq!(arguments(&command(&[]), path), ["/a b"]);
        assert_eq!(arguments(&command(&["-n"]), path), ["-n", "/a b"]);
        assert_eq!(
            arguments(&command(&["--dir={path}", "-x"]), path),
            ["--dir=/a b", "-x"]
        );
    }

    #[test]
    fn programs() {
        assert!(find_program("git").is_some());
        assert!(find_program("no-such-program").is_none());
        assert!(find_program("./git").is_none());
    }

    #[test]
    fn installed_editors_can_start() {
        for editor in installed().editors {
            assert!(find_program(&editor.command.program).is_some());
        }
    }

    #[test]
    fn urls() {
        assert!(check_url("https://example.com/a?b#c").is_ok());
        for bad in [
            "file:///etc/passwd",
            "javascript:x",
            "ssh://a",
            "",
            "https://a b",
        ] {
            assert!(check_url(bad).is_err(), "{bad}");
        }
    }
}
