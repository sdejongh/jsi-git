//! How the helper processes started by git talk to the app: one JSON line each way, over a local
//! socket (a named pipe on Windows).

use std::io::{self, BufRead, Read, Write};

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};

/// Where the app listens.
pub const SOCKET_VARIABLE: &str = "JSI_GIT_SOCKET";
/// Proves that the helper was started by a command of the app, and tells which one.
pub const TOKEN_VARIABLE: &str = "JSI_GIT_TOKEN";

/// Todo lists of huge rebases are the biggest messages.
const MAX_MESSAGE: u64 = 64 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
pub struct Message {
    pub token: String,
    #[serde(flatten)]
    pub request: HelperRequest,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum HelperRequest {
    Askpass {
        prompt: String,
        /// Value of `SSH_ASKPASS_PROMPT`.
        hint: Option<String>,
        /// Whether git asks, through `GIT_ASKPASS`, and not ssh. `false` if it is not certain.
        is_from_git: bool,
    },
    Editor {
        file_name: String,
        /// Escaped with [`git_core::text::escape`], as it may not be UTF-8.
        content: String,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum HelperReply {
    /// What to print, or the new content of the file.
    Answer {
        text: String,
    },
    Cancelled,
}

fn too_long() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "incomplete message")
}

fn decode<T: DeserializeOwned>(line: &[u8]) -> io::Result<T> {
    if line.last() != Some(&b'\n') {
        return Err(too_long());
    }
    // The error could quote a secret.
    serde_json::from_slice(line)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "invalid message"))
}

fn encode(message: &impl Serialize) -> io::Result<Vec<u8>> {
    let mut line = serde_json::to_vec(message)?;
    line.push(b'\n');
    Ok(line)
}

pub async fn receive<T: DeserializeOwned>(stream: &mut (impl AsyncRead + Unpin)) -> io::Result<T> {
    let mut line = Vec::new();
    BufReader::new(stream.take(MAX_MESSAGE))
        .read_until(b'\n', &mut line)
        .await?;
    decode(&line)
}

pub async fn send(
    stream: &mut (impl AsyncWrite + Unpin),
    message: &impl Serialize,
) -> io::Result<()> {
    stream.write_all(&encode(message)?).await?;
    stream.flush().await
}

/// The side of the helper: connects, asks, and waits for the answer.
pub fn ask(socket: &str, message: &Message) -> io::Result<HelperReply> {
    fn exchange(stream: &mut (impl Read + Write), message: &Message) -> io::Result<HelperReply> {
        stream.write_all(&encode(message)?)?;
        stream.flush()?;
        let mut line = Vec::new();
        io::BufReader::new(stream.take(MAX_MESSAGE)).read_until(b'\n', &mut line)?;
        decode(&line)
    }

    #[cfg(unix)]
    {
        exchange(
            &mut std::os::unix::net::UnixStream::connect(socket)?,
            message,
        )
    }
    #[cfg(windows)]
    {
        const ERROR_PIPE_BUSY: i32 = 231;
        let mut attempts = 100;
        loop {
            attempts -= 1;
            let pipe = std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(socket);
            match pipe {
                Ok(mut pipe) => return exchange(&mut pipe, message),
                // The app is accepting another helper at this very moment.
                Err(error) if attempts > 0 && error.raw_os_error() == Some(ERROR_PIPE_BUSY) => {
                    std::thread::sleep(std::time::Duration::from_millis(50));
                }
                Err(error) => return Err(error),
            }
        }
    }
}

pub use listener::Listener;

#[cfg(unix)]
mod listener {
    use std::{fs, os::unix::fs::DirBuilderExt, path::PathBuf};

    use tokio::net::{UnixListener, UnixStream};

    use super::io;
    use crate::ids::random_hex;

    /// A socket in a directory that only the user can enter.
    pub struct Listener {
        directory: PathBuf,
        listener: UnixListener,
    }

    impl Listener {
        pub fn bind() -> io::Result<Self> {
            let base = std::env::var_os("XDG_RUNTIME_DIR")
                .map(PathBuf::from)
                .filter(|path| path.is_dir())
                .unwrap_or_else(std::env::temp_dir);
            // Paths of sockets are limited to about 100 characters.
            let directory = base.join(format!("jsi-git-{}", random_hex(8)));
            fs::DirBuilder::new().mode(0o700).create(&directory)?;
            let listener = UnixListener::bind(directory.join("socket"));
            let listener = listener.inspect_err(|_| {
                let _ = fs::remove_dir(&directory);
            })?;
            Ok(Self {
                directory,
                listener,
            })
        }

        pub fn address(&self) -> String {
            self.directory.join("socket").to_string_lossy().into_owned()
        }

        pub async fn accept(&mut self) -> io::Result<UnixStream> {
            Ok(self.listener.accept().await?.0)
        }
    }

    impl Drop for Listener {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.directory);
        }
    }
}

#[cfg(windows)]
mod listener {
    use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};

    use super::io;
    use crate::ids::random_hex;

    /// A pipe with a name nobody can guess. By default, Windows only lets the user write to it.
    pub struct Listener {
        name: String,
        next: NamedPipeServer,
    }

    impl Listener {
        pub fn bind() -> io::Result<Self> {
            let name = format!(r"\\.\pipe\jsi-git-{}", random_hex(16));
            let next = ServerOptions::new()
                .first_pipe_instance(true)
                .create(&name)?;
            Ok(Self { name, next })
        }

        pub fn address(&self) -> String {
            self.name.clone()
        }

        pub async fn accept(&mut self) -> io::Result<NamedPipeServer> {
            self.next.connect().await?;
            // The next one exists before this one is used: there is always one to connect to.
            let next = ServerOptions::new().create(&self.name)?;
            Ok(std::mem::replace(&mut self.next, next))
        }
    }
}
