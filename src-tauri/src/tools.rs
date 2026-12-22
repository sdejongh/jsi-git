//! Starting the other programs of the user: terminal, text editor, file manager, browser.

use std::{
    env,
    ffi::OsString,
    path::{Path, PathBuf},
    process::Stdio,
};

use crate::{
    error::{AppError, AppErrorKind, AppResult},
    settings::ToolCommand,
};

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

/// Opens a file or a directory in the editor of the settings. There is no reliable default.
pub fn open_editor(path: &Path, configured: Option<&ToolCommand>) -> AppResult<()> {
    let command = configured.ok_or_else(|| not_found("no editor is chosen in the settings"))?;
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

/// Finds a program in `PATH`, unless the name is already a path.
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
    env::split_paths(&env::var_os("PATH")?)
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
