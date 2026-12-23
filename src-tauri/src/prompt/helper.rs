//! The program as git and ssh start it: to ask a password, or as an editor. It has no window, and
//! relays everything to the running app.

use std::{env, ffi::OsString, fs, io::Write, path::Path, process::ExitCode};

use git_core::text;

use super::protocol::{self, HelperReply, HelperRequest, Message, SOCKET_VARIABLE, TOKEN_VARIABLE};

pub const ASKPASS_ARGUMENT: &str = "--askpass";
pub const EDITOR_ARGUMENT: &str = "--editor";

/// Runs as a helper if the program was started as one.
pub fn run_if_requested() -> Option<ExitCode> {
    let args: Vec<OsString> = env::args_os().skip(1).collect();
    let first = args.first()?;
    if first == EDITOR_ARGUMENT {
        return Some(finish(args.last().map_or_else(
            || Err("no file to edit".to_owned()),
            |file| edit(Path::new(file)),
        )));
    }
    let prompt = if first == ASKPASS_ARGUMENT {
        args.get(1)
    } else if env::var_os(TOKEN_VARIABLE).is_some() && args.len() == 1 {
        // `GIT_ASKPASS` and `SSH_ASKPASS` are the path of a program, without arguments: git and ssh
        // add the question.
        Some(first)
    } else {
        return None;
    };
    let prompt = prompt.map(|prompt| prompt.to_string_lossy().into_owned());
    Some(finish(ask_password(prompt.unwrap_or_default())))
}

/// `Ok(false)` if the user cancelled.
fn finish(result: Result<bool, String>) -> ExitCode {
    match result {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(message) => {
            // Shown by git, so it ends up in the error of the command.
            eprintln!("JSI Git: {message}");
            ExitCode::FAILURE
        }
    }
}

fn ask(request: HelperRequest) -> Result<HelperReply, String> {
    let variable = |name| env::var(name).map_err(|_| "not started by the app".to_owned());
    let message = Message {
        token: variable(TOKEN_VARIABLE)?,
        request,
    };
    protocol::ask(&variable(SOCKET_VARIABLE)?, &message)
        .map_err(|error| format!("the app does not answer: {error}"))
}

/// The path of this program for `GIT_ASKPASS`. It is written in another way than for `SSH_ASKPASS`,
/// since it is all that the helper can see of who started it.
pub fn path_for_git(program: &Path) -> OsString {
    let unchanged = program.as_os_str().to_owned();
    let (Some(directory), Some(name)) = (program.parent(), program.file_name()) else {
        return unchanged;
    };
    // Windows takes these paths literally.
    if directory.as_os_str().is_empty() || program.to_string_lossy().starts_with(r"\\?\") {
        return unchanged;
    }
    // Not with `join`, which could simplify the path.
    let mut path = directory.as_os_str().to_owned();
    path.push(format!("{0}.{0}", std::path::MAIN_SEPARATOR));
    path.push(name);
    path
}

/// If something on the way rewrites the path, the answer is `false`, which is the careful one.
fn is_from_git() -> bool {
    let for_git = env::var_os("GIT_ASKPASS");
    for_git.is_some() && for_git != env::var_os("SSH_ASKPASS") && env::args_os().next() == for_git
}

fn ask_password(prompt: String) -> Result<bool, String> {
    let hint = env::var("SSH_ASKPASS_PROMPT").ok();
    let request = HelperRequest::Askpass {
        prompt,
        hint,
        is_from_git: is_from_git(),
    };
    match ask(request)? {
        HelperReply::Answer { text } => {
            let mut stdout = std::io::stdout().lock();
            writeln!(stdout, "{text}")
                .and_then(|()| stdout.flush())
                .map_err(|error| error.to_string())?;
            Ok(true)
        }
        HelperReply::Cancelled => Ok(false),
    }
}

fn edit(file: &Path) -> Result<bool, String> {
    let failed = |error: std::io::Error| format!("'{}': {error}", file.display());
    let content = match fs::read(file) {
        Ok(content) => content,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(error) => return Err(failed(error)),
    };
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    let reply = ask(HelperRequest::Editor {
        file_name: name.into_owned(),
        content: text::escape(&content),
    })?;
    match reply {
        HelperReply::Answer { text } => {
            let content = text::unescape(&text).map_err(|error| error.message)?;
            fs::write(file, content).map_err(failed)?;
            Ok(true)
        }
        HelperReply::Cancelled => Ok(false),
    }
}
