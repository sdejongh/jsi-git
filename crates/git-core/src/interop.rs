//! Exchange with other systems: fast-import streams, Subversion, Perforce, CVS, and serving a
//! repository with `git daemon` or `instaweb`.
//!
//! What is not installed is reported by [`available`], and fails with
//! [`GitErrorKind::Unsupported`].
//!
//! **Destructive**: [`fast_import`], and the `rebase` actions of [`svn`] and [`p4`]. The caller takes
//! a restore point first. [`svn`] `Dcommit` and [`p4`] `Submit` publish to a server, which cannot be
//! undone.
//!
//! **Runs programs**: the helpers of svn, p4 and cvs run their own clients, hooks and the
//! programs of their configuration; [`instaweb_start`] runs a web server.

use std::{
    fs::File,
    io::{BufWriter, Write},
    net::{IpAddr, Ipv4Addr},
    ops::ControlFlow,
    path::Path,
};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    error::{GitError, GitErrorKind, Result},
    repo,
    runner::{Cmd, Git, StreamEvent},
    system, text,
    validate::{RemoteUrl, Revision, checked_string, no_nul},
};

/// Which of the optional components are installed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct InteropComponents {
    pub svn: bool,
    pub p4: bool,
    pub cvsimport: bool,
    pub daemon: bool,
    pub instaweb: bool,
}

/// Whether the commands of git are installed. The clients they need (`svn`, `p4`, `cvsps`, a web
/// server) are only found out when used.
pub async fn available(git: &Git) -> Result<InteropComponents> {
    Ok(InteropComponents {
        svn: git.has_subcommand("svn").await?,
        p4: git.has_subcommand("p4").await?,
        cvsimport: git.has_subcommand("cvsimport").await?,
        daemon: git.has_subcommand("daemon").await?,
        instaweb: git.has_subcommand("instaweb").await?,
    })
}

async fn require(git: &Git, name: &str) -> Result<()> {
    if git.has_subcommand(name).await? {
        return Ok(());
    }
    Err(GitError::new(
        GitErrorKind::Unsupported,
        format!("'git {name}' is not installed"),
    ))
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct FastExportOptions {
    /// What to export. Everything but restore points if empty.
    #[ts(as = "Option<_>", optional)]
    pub revisions: Vec<Revision>,
    /// Removes the signatures of tags, which cannot be kept. Otherwise signed tags stop the export.
    #[ts(as = "Option<_>", optional)]
    pub strip_signatures: bool,
}

/// Writes the history as a fast-import stream to `file`.
pub async fn fast_export(git: &Git, file: &Path, options: &FastExportOptions) -> Result<()> {
    system::absolute(file)?;
    let signed = if options.strip_signatures {
        "--signed-tags=strip"
    } else {
        "--signed-tags=abort"
    };
    let cmd = git.read("fast-export").arg(signed);
    let cmd = if options.revisions.is_empty() {
        cmd.args(["--exclude=refs/jsi-git/*", "--all"])
    } else {
        cmd.revs(&options.revisions)
    };
    let mut out = BufWriter::new(File::create(file)?);
    let mut failure = None;
    cmd.stream(b'\n', |event| {
        if let StreamEvent::Stdout(line) = event
            && let Err(error) = out.write_all(line).and_then(|()| out.write_all(b"\n"))
        {
            failure = Some(error);
            return ControlFlow::Break(());
        }
        ControlFlow::Continue(())
    })
    .await?;
    if let Some(error) = failure {
        return Err(error.into());
    }
    out.flush()?;
    Ok(())
}

/// Imports a fast-import stream. The whole file is read in memory. With `force`, refs can move
/// backwards. **Destructive.**
pub async fn fast_import(git: &Git, file: &Path, force: bool) -> Result<()> {
    let stream = std::fs::read(system::absolute(file)?)?;
    git.write("fast-import")
        .arg("--quiet")
        .arg_if(force, "--force")
        .stdin(stream)
        .run()
        .await?;
    Ok(())
}

async fn transcript(cmd: Cmd) -> Result<String> {
    let output = cmd.run().await?;
    let mut printed = text::lossy(&output.stdout);
    printed.push_str(&output.stderr);
    Ok(printed)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum SvnAction {
    /// Run in a `Git` bound to the parent of the new directory.
    Clone {
        url: RemoteUrl,
        directory: String,
        /// `trunk`, `branches` and `tags` at their usual places.
        standard_layout: bool,
        /// File mapping Subversion users to authors.
        authors_file: Option<String>,
    },
    Fetch,
    Rebase,
    /// Publishes local commits to the server.
    Dcommit {
        dry_run: bool,
    },
    Info,
}

/// `git svn`. Returns what it prints. Cancellable.
pub async fn svn(git: &Git, action: &SvnAction) -> Result<String> {
    require(git, "svn").await?;
    let cmd = git.write("svn");
    let cmd = match action {
        SvnAction::Clone {
            url,
            directory,
            standard_layout,
            authors_file,
        } => {
            system::absolute(directory.as_ref())?;
            let mut cmd = cmd.arg("clone").arg_if(*standard_layout, "--stdlayout");
            if let Some(file) = authors_file {
                system::absolute(file.as_ref())?;
                cmd = cmd.arg(format!("--authors-file={}", no_nul("the file", file)?));
            }
            cmd.arg(url).arg(no_nul("the directory", directory)?)
        }
        SvnAction::Fetch => cmd.arg("fetch"),
        SvnAction::Rebase => cmd.arg("rebase"),
        SvnAction::Dcommit { dry_run } => cmd.arg("dcommit").arg_if(*dry_run, "--dry-run"),
        SvnAction::Info => cmd.arg("info"),
    };
    transcript(cmd).await
}

checked_string!(
    /// A Perforce depot path, such as `//depot/project` or `//depot/project@all`.
    DepotPath,
    "depot path",
    |path| {
        if !path.starts_with("//") {
            return Err("it must start with //");
        }
        if path.chars().any(char::is_control) {
            return Err("it contains a control character");
        }
        Ok(())
    }
);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum P4Action {
    Clone {
        depot: DepotPath,
        directory: String,
    },
    Sync,
    Rebase,
    /// Publishes local commits to the server.
    Submit {
        dry_run: bool,
    },
}

/// `git p4`. The server and user come from the `P4*` environment. Returns what it prints.
pub async fn p4(git: &Git, action: &P4Action) -> Result<String> {
    require(git, "p4").await?;
    let cmd = git.write("p4");
    let cmd = match action {
        P4Action::Clone { depot, directory } => {
            system::absolute(directory.as_ref())?;
            cmd.arg("clone")
                .arg(format!(
                    "--destination={}",
                    no_nul("the directory", directory)?
                ))
                .arg(depot)
        }
        P4Action::Sync => cmd.arg("sync"),
        P4Action::Rebase => cmd.arg("rebase"),
        P4Action::Submit { dry_run } => cmd.arg("submit").arg_if(*dry_run, "--dry-run"),
    };
    transcript(cmd).await
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct CvsImportOptions {
    /// The CVSROOT, such as `:pserver:user@host:/cvs`.
    #[ts(as = "Option<_>", optional)]
    pub root: String,
    #[ts(as = "Option<_>", optional)]
    pub module: String,
    /// The repository to create or update.
    #[ts(as = "Option<_>", optional)]
    pub directory: String,
    pub authors_file: Option<String>,
}

/// `git cvsimport`, which needs `cvsps`. Returns what it prints.
pub async fn cvsimport(git: &Git, options: &CvsImportOptions) -> Result<String> {
    require(git, "cvsimport").await?;
    system::absolute(options.directory.as_ref())?;
    if options.root.is_empty() || options.module.is_empty() || options.module.starts_with('-') {
        return Err(GitError::invalid("a CVSROOT and a module are needed"));
    }
    let mut cmd = git
        .write("cvsimport")
        .args(["-v", "-d"])
        // `:pserver:user:password@host:/cvs` is not a URL that the log would mask.
        .secret_arg(no_nul("the CVSROOT", &options.root)?)
        .arg("-C")
        .arg(no_nul("the directory", &options.directory)?);
    if let Some(file) = &options.authors_file {
        system::absolute(file.as_ref())?;
        cmd = cmd.arg("-A").arg(no_nul("the file", file)?);
    }
    transcript(cmd.arg(no_nul("the module", &options.module)?)).await
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, optional_fields)]
pub struct DaemonOptions {
    /// 9418 if not given.
    pub port: Option<u16>,
    /// An IP address to listen on. **The loopback address if not given**: nothing is reachable
    /// from the network unless asked for.
    pub listen: Option<String>,
    /// Lets clients push, without any authentication.
    #[ts(as = "Option<_>", optional)]
    pub allow_push: bool,
}

/// What clients clone from a running [`daemon`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DaemonInfo {
    pub url: String,
}

/// The arguments that make `git daemon` serve `served`, under `base`, and nothing else.
fn daemon_arguments(
    address: IpAddr,
    port: u16,
    base: &str,
    served: &str,
    allow_push: bool,
) -> Vec<String> {
    let push = if allow_push {
        "--enable=receive-pack"
    } else {
        "--disable=receive-pack"
    };
    [
        "--verbose",
        "--reuseaddr",
        // Only the directory given last, exactly.
        "--strict-paths",
        "--export-all",
        "--log-destination=stderr",
        "--disable=upload-archive",
        push,
        // The configuration of the repository cannot widen any of this.
        "--forbid-override=receive-pack",
        "--forbid-override=upload-pack",
        "--forbid-override=upload-archive",
    ]
    .map(str::to_owned)
    .into_iter()
    .chain([
        format!("--listen={address}"),
        format!("--port={port}"),
        format!("--base-path={base}"),
        served.to_owned(),
    ])
    .collect()
}

/// Serves this repository, and no other, with `git daemon` until the token of `git` is cancelled,
/// which is then a success. `ready` is called once it accepts connections.
pub async fn daemon(
    git: &Git,
    options: &DaemonOptions,
    ready: impl FnOnce(DaemonInfo) + Send,
) -> Result<()> {
    require(git, "daemon").await?;
    let address: IpAddr = match &options.listen {
        Some(address) => address
            .parse()
            .map_err(|_| GitError::invalid(format!("'{address}' is not an IP address")))?,
        None => IpAddr::V4(Ipv4Addr::LOCALHOST),
    };
    let port = options.port.unwrap_or(9418);
    // The daemon compares the requested directory with the allowed one as text.
    let served = repo::open(git).await?.common_dir;
    let (Some(base), Some(served)) = (served.parent(), served.to_str()) else {
        return Err(GitError::invalid("this repository cannot be served"));
    };
    let base = base
        .to_str()
        .ok_or_else(|| GitError::invalid("this repository cannot be served"))?;
    // What follows the base in the address: `name.git` or `.git`.
    let name = served[base.len()..].trim_start_matches(['/', '\\']);
    // A non-bare repository is served as `<worktree>/.git`, so that the URL has its name.
    let (base, name) = match (name, Path::new(base).parent().and_then(Path::to_str)) {
        (".git", Some(above)) => (above, served[above.len()..].trim_start_matches(['/', '\\'])),
        _ => (base, name),
    };
    let host = match address {
        IpAddr::V4(address) => address.to_string(),
        IpAddr::V6(address) => format!("[{address}]"),
    };
    let info = DaemonInfo {
        url: format!("git://{host}:{port}/{}", name.replace('\\', "/")),
    };
    let cmd = git.read("daemon").args(daemon_arguments(
        address,
        port,
        base,
        served,
        options.allow_push,
    ));
    let mut ready = Some((ready, info));
    let result = cmd
        .stream(b'\n', |event| {
            // The only signal there is. Same words from git 2.40 to 2.98.
            if let StreamEvent::Stderr(line) = event
                && text::lossy(line).contains("Ready to rumble")
                && let Some((ready, info)) = ready.take()
            {
                ready(info);
            }
            ControlFlow::Continue(())
        })
        .await;
    match result {
        Err(error) if !error.is(GitErrorKind::Cancelled) => Err(error),
        _ => Ok(()),
    }
}

/// The web server `instaweb` runs.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum InstawebServer {
    #[default]
    Lighttpd,
    Apache2,
    Python,
    Webrick,
    Plackup,
}

/// Starts gitweb for this repository, listening on the loopback address only. It keeps running
/// after this returns: stop it with [`instaweb_stop`]. Returns its URL. **Runs a web server.**
pub async fn instaweb_start(git: &Git, server: InstawebServer, port: u16) -> Result<String> {
    require(git, "instaweb").await?;
    let server = match server {
        InstawebServer::Lighttpd => "lighttpd",
        InstawebServer::Apache2 => "apache2",
        InstawebServer::Python => "python",
        InstawebServer::Webrick => "webrick",
        InstawebServer::Plackup => "plackup",
    };
    git.write("instaweb")
        .args(["--local", "--start"])
        .arg(format!("--httpd={server}"))
        .arg(format!("--port={port}"))
        .run()
        .await?;
    Ok(format!("http://127.0.0.1:{port}/"))
}

pub async fn instaweb_stop(git: &Git) -> Result<()> {
    require(git, "instaweb").await?;
    git.write("instaweb").arg("--stop").run().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_daemon_is_closed_by_default() {
        let loopback = IpAddr::V4(Ipv4Addr::LOCALHOST);
        let args = daemon_arguments(loopback, 9418, "/srv", "/srv/a/.git", false);
        for expected in [
            "--listen=127.0.0.1",
            "--strict-paths",
            "--disable=receive-pack",
            "--forbid-override=receive-pack",
        ] {
            assert!(args.iter().any(|arg| arg == expected), "{expected}");
        }
        // One directory only, as the only argument that is not an option.
        let directories: Vec<_> = args.iter().filter(|arg| !arg.starts_with("--")).collect();
        assert_eq!(directories, ["/srv/a/.git"]);
    }
}
