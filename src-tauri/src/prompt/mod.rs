//! Questions that git and ssh ask while they run.
//!
//! Git starts this same program as its askpass or its editor (see [`helper`]). That process sends
//! the question to the app through a local socket (see [`protocol`]), and the app asks the user
//! with an event. Each command gets a random token of its own, valid while it runs: it proves that
//! the question comes from a command of the app, and tells which one.
//!
//! A stored secret only answers a question about a server that the command is known to talk to (see
//! [`binding`]). Any other question goes to the user, or is refused if nobody is there.
//!
//! Secrets only travel from the UI to git, and to the keyring when the user asks for it. Events
//! and logs never contain any.

pub mod binding;
pub mod classify;
pub mod helper;
pub mod protocol;

use std::{
    collections::{HashMap, VecDeque},
    ffi::OsString,
    io,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use git_core::{Git, GitErrorKind, text};
use serde::{Deserialize, Serialize};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite},
    sync::oneshot,
};
use tokio_util::{sync::CancellationToken, task::TaskTracker};
use ts_rs::TS;

use crate::{
    error::{AppError, AppErrorKind, AppResult, ErrorKind},
    events::{AppEvent, AppProblem, EventSink},
    ids::{OpId, PromptId, RepoId, random_hex},
    secrets::{Remember, Secret, StoredCredential, Vault},
};
use binding::Expected;
use classify::{PromptKind, Question, classify};
use protocol::{HelperReply, HelperRequest, Listener, Message, SOCKET_VARIABLE, TOKEN_VARIABLE};

/// How long to wait for the user.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub prompt: Duration,
    /// Writing a message can take a while.
    pub editor: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            prompt: Duration::from_secs(5 * 60),
            editor: Duration::from_secs(24 * 3600),
        }
    }
}

/// A question for the user. Answer with `prompt_reply`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PromptRequest {
    pub id: PromptId,
    pub repo_id: Option<RepoId>,
    pub op_id: Option<OpId>,
    pub kind: PromptKind,
    /// The question as git or ssh words it, in English.
    pub message: String,
    pub host: Option<String>,
    pub username: Option<String>,
    pub key_path: Option<String>,
    pub fingerprint: Option<String>,
    /// Whether the answer can be remembered.
    pub can_remember: bool,
    /// Whether a stored or typed answer to the same question was just refused.
    pub is_retry: bool,
}

/// What a file opened by git is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum EditorFile {
    CommitMessage,
    TagMessage,
    /// Todo list of an interactive rebase.
    RebaseTodo,
    BranchDescription,
    Note,
    Other,
}

impl EditorFile {
    fn from_name(name: &str) -> Self {
        match name {
            "COMMIT_EDITMSG" | "MERGE_MSG" | "SQUASH_MSG" => Self::CommitMessage,
            "TAG_EDITMSG" => Self::TagMessage,
            "git-rebase-todo" => Self::RebaseTodo,
            "EDIT_DESCRIPTION" => Self::BranchDescription,
            "NOTES_EDITMSG" => Self::Note,
            _ => Self::Other,
        }
    }
}

/// Git opened its editor on a file. Answer with `editor_reply`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct EditorRequest {
    pub id: PromptId,
    pub repo_id: Option<RepoId>,
    pub op_id: Option<OpId>,
    pub file: EditorFile,
    /// Such as `COMMIT_EDITMSG`.
    pub file_name: String,
    /// Bytes that are not UTF-8 are escaped like in a `RepoPath`: send them back unchanged.
    pub content: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum PromptOutcome {
    Answered,
    Cancelled,
    /// Nobody answered in time.
    Expired,
    /// The command ended or was cancelled.
    Abandoned,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PromptClosed {
    pub id: PromptId,
    pub outcome: PromptOutcome,
}

/// The questions waiting for an answer.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OpenPrompts {
    pub prompts: Vec<PromptRequest>,
    pub editors: Vec<EditorRequest>,
}

#[derive(Debug, Clone, Deserialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum PromptAnswer {
    Value {
        #[ts(type = "string")]
        value: Secret,
        #[serde(default)]
        #[ts(as = "Option<_>", optional)]
        remember: Remember,
    },
    /// For `hostKey` and `confirm`.
    Confirm {
        accepted: bool,
    },
    Cancel,
}

/// What to answer when git opens its editor.
#[derive(Debug, Clone)]
pub struct EditorPlan {
    prepared: VecDeque<(EditorFile, String)>,
    otherwise: EditorFallback,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EditorFallback {
    /// Ask the user.
    Ask,
    /// Accept the content that git proposes.
    Keep,
    /// Refuse, which stops the command.
    Cancel,
}

impl EditorPlan {
    pub fn new(otherwise: EditorFallback) -> Self {
        Self {
            prepared: VecDeque::new(),
            otherwise,
        }
    }

    /// Adds the content for the next file of this kind that git opens. Several contents of the same
    /// kind are used in the order they were added, as for the messages of a rebase.
    pub fn with(mut self, file: EditorFile, content: impl Into<String>) -> Self {
        self.prepared.push_back((file, content.into()));
        self
    }

    fn take(&mut self, file: EditorFile) -> Option<String> {
        let index = self.prepared.iter().position(|(kind, _)| *kind == file)?;
        self.prepared.remove(index).map(|(_, content)| content)
    }
}

enum Reply {
    Prompt(PromptAnswer),
    Editor(Option<String>),
}

struct Waiting {
    sender: oneshot::Sender<Reply>,
    request: AppEvent,
}

struct Inner {
    sink: Arc<dyn EventSink>,
    vault: Arc<Vault>,
    /// This program, which git starts as its helper.
    program: PathBuf,
    address: String,
    limits: Limits,
    sessions: Mutex<HashMap<String, Arc<Session>>>,
    waiting: Mutex<HashMap<PromptId, Waiting>>,
}

/// Who a session works for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Audience {
    User,
    /// Nobody asked for this operation: only stored answers are used, and other questions refused.
    Nobody,
}

/// One command, or several that are part of the same operation.
struct Session {
    audience: Audience,
    repo_id: Option<RepoId>,
    op_id: Option<OpId>,
    expected: Expected,
    /// To find what the repository expects besides, only when there is a question.
    git: Option<Git>,
    editor: Mutex<Option<EditorPlan>>,
    /// Questions already answered. If git asks again, the answer was wrong.
    answered: Mutex<Vec<StoredCredential>>,
    /// Among them, those answered from the vault.
    from_vault: Mutex<Vec<StoredCredential>>,
    /// To store if the command succeeds.
    to_store: Mutex<Vec<(StoredCredential, Secret, Remember)>>,
    is_cancelled: AtomicBool,
}

impl Session {
    /// Whether the vault can be opened for this secret.
    async fn expects(&self, credential: &StoredCredential, is_from_git: bool) -> bool {
        if self.expected.allows(credential, is_from_git) {
            return true;
        }
        match &self.git {
            Some(git) => {
                let implicit = binding::implicit(git).await;
                implicit.allows(credential, is_from_git)
            }
            None => false,
        }
    }
}

#[derive(Clone)]
pub struct Prompts {
    inner: Arc<Inner>,
    stop: CancellationToken,
    listening: TaskTracker,
}

impl Prompts {
    /// Starts to listen. Must be called in a tokio runtime.
    pub fn start(
        sink: Arc<dyn EventSink>,
        vault: Arc<Vault>,
        program: PathBuf,
        limits: Limits,
    ) -> io::Result<Self> {
        let mut listener = Listener::bind()?;
        let inner = Arc::new(Inner {
            sink,
            vault,
            program,
            address: listener.address(),
            limits,
            sessions: Mutex::default(),
            waiting: Mutex::default(),
        });
        let prompts = Self {
            inner: inner.clone(),
            stop: CancellationToken::new(),
            listening: TaskTracker::new(),
        };
        let stop = prompts.stop.clone();
        prompts.listening.spawn(async move {
            loop {
                let accepted = tokio::select! {
                    accepted = listener.accept() => accepted,
                    // Drops the listener, which removes the socket.
                    () = stop.cancelled() => return,
                };
                match accepted {
                    Ok(stream) => {
                        let inner = inner.clone();
                        tokio::spawn(async move { inner.serve(stream).await });
                    }
                    // Such as too many open files.
                    Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
                }
            }
        });
        Ok(prompts)
    }

    /// Stops to listen.
    pub async fn stop(&self) {
        self.stop.cancel();
        self.listening.close();
        self.listening.wait().await;
    }

    /// Prepares the answers for one operation. Without a plan, git accepts the texts it proposes.
    /// `git` is the repository, without the variables of a session.
    pub fn session(
        &self,
        repo_id: Option<RepoId>,
        op_id: Option<OpId>,
        editor: Option<EditorPlan>,
        audience: Audience,
        expected: Expected,
        git: Option<Git>,
    ) -> PromptSession {
        let token = random_hex(32);
        let session = Arc::new(Session {
            audience,
            repo_id,
            op_id,
            expected,
            git,
            editor: Mutex::new(editor),
            answered: Mutex::default(),
            from_vault: Mutex::default(),
            to_store: Mutex::default(),
            is_cancelled: AtomicBool::new(false),
        });
        crate::lock(&self.inner.sessions).insert(token.clone(), session.clone());
        PromptSession {
            prompts: self.inner.clone(),
            token,
            session,
        }
    }

    pub fn open(&self) -> OpenPrompts {
        let mut open = OpenPrompts::default();
        for waiting in crate::lock(&self.inner.waiting).values() {
            match &waiting.request {
                AppEvent::PromptRequest(request) => open.prompts.push(request.clone()),
                AppEvent::EditorRequest(request) => open.editors.push(request.clone()),
                _ => {}
            }
        }
        open
    }

    pub fn reply(&self, id: &PromptId, answer: PromptAnswer) -> AppResult<()> {
        self.inner.reply(id, Reply::Prompt(answer))
    }

    /// `None` refuses to edit the file, which usually stops the command.
    pub fn reply_editor(&self, id: &PromptId, content: Option<String>) -> AppResult<()> {
        if let Some(content) = &content {
            text::unescape(content)?;
        }
        self.inner.reply(id, Reply::Editor(content))
    }
}

/// Lets the commands of an operation ask questions, until it is dropped.
pub struct PromptSession {
    prompts: Arc<Inner>,
    token: String,
    session: Arc<Session>,
}

impl Drop for PromptSession {
    fn drop(&mut self) {
        crate::lock(&self.prompts.sessions).remove(&self.token);
    }
}

impl PromptSession {
    /// Variables to give to git.
    pub fn env(&self) -> Vec<(&'static str, OsString)> {
        let program = self.prompts.program.clone().into_os_string();
        let mut variables = vec![
            (SOCKET_VARIABLE, self.prompts.address.clone().into()),
            (TOKEN_VARIABLE, self.token.clone().into()),
            ("GIT_ASKPASS", helper::path_for_git(&self.prompts.program)),
            ("SSH_ASKPASS", program),
            ("SSH_ASKPASS_REQUIRE", "force".into()),
        ];
        // Versions of ssh before 8.4 only look at this one.
        if cfg!(unix) && std::env::var_os("DISPLAY").is_none() {
            variables.push(("DISPLAY", ":0".into()));
        }
        if crate::lock(&self.session.editor).is_some() {
            let editor = editor_command(&self.prompts.program);
            variables.push(("GIT_EDITOR", editor.clone().into()));
            variables.push(("GIT_SEQUENCE_EDITOR", editor.into()));
        }
        variables
    }

    /// Ends the operation: keeps the answers that worked, and forgets those that did not.
    pub async fn finish<T>(self, result: AppResult<T>) -> AppResult<T> {
        let vault = &self.prompts.vault;
        let failure = match &result {
            Ok(_) => None,
            Err(error) => Some(error.kind),
        };
        if failure == Some(ErrorKind::Git(GitErrorKind::AuthFailed)) {
            let refused = std::mem::take(&mut *crate::lock(&self.session.from_vault));
            for credential in refused {
                // Otherwise it would be tried again, and could lock the account.
                let _ = vault.forget(&credential).await;
            }
        }
        if failure.is_none_or(proves_authentication) {
            let accepted = std::mem::take(&mut *crate::lock(&self.session.to_store));
            let mut problem = None;
            for (credential, secret, remember) in accepted {
                let stored = vault.remember(&credential, secret.clone(), remember).await;
                if let Err(error) = stored {
                    // The next best thing. The operation itself went well.
                    let _ = vault.remember(&credential, secret, Remember::Session).await;
                    problem = Some(error);
                }
            }
            if let Some(error) = problem {
                let problem = AppProblem { error };
                self.prompts.sink.emit(AppEvent::AppProblem(problem));
            }
        }
        result.map_err(|mut error| {
            if self.session.is_cancelled.load(Ordering::Relaxed) {
                // Git reports a refused question as a failed authentication.
                error.kind = ErrorKind::Git(GitErrorKind::Cancelled);
            }
            error
        })
    }
}

/// Whether an operation that failed for this reason did reach the server with the right password.
fn proves_authentication(kind: ErrorKind) -> bool {
    use GitErrorKind::{
        AlreadyExists, Conflict, DirtyWorktree, DivergentBranches, LeaseRejected, NonFastForward,
        RemoteRejected,
    };
    matches!(
        kind,
        ErrorKind::Git(
            AlreadyExists
                | Conflict
                | DirtyWorktree
                | DivergentBranches
                | LeaseRejected
                | NonFastForward
                | RemoteRejected
        )
    )
}

/// Git passes its editor to a shell, including on Windows.
fn editor_command(program: &Path) -> String {
    let program = program.to_string_lossy();
    let program = match cfg!(windows) {
        true => program.replace('\\', "/"),
        false => program.into_owned(),
    };
    format!(
        "'{}' {}",
        program.replace('\'', r"'\''"),
        helper::EDITOR_ARGUMENT
    )
}

impl Inner {
    fn reply(&self, id: &PromptId, reply: Reply) -> AppResult<()> {
        let closed = || {
            AppError::new(
                AppErrorKind::PromptClosed,
                "this question does not wait for an answer any more",
            )
        };
        let waiting = crate::lock(&self.waiting).remove(id).ok_or_else(closed)?;
        waiting.sender.send(reply).map_err(|_| closed())
    }

    async fn serve(&self, mut stream: impl AsyncRead + AsyncWrite + Unpin + Send) {
        const GREETING: Duration = Duration::from_secs(10);
        let message = tokio::time::timeout(GREETING, protocol::receive::<Message>(&mut stream));
        let Ok(Ok(Message { token, request })) = message.await else {
            return;
        };
        let Some(session) = crate::lock(&self.sessions).get(&token).cloned() else {
            return;
        };
        let reply = match request {
            HelperRequest::Askpass {
                prompt,
                hint,
                is_from_git,
            } => {
                let question = classify(&prompt, hint.as_deref());
                self.ask_password(&session, &mut stream, &prompt, question, is_from_git)
                    .await
            }
            HelperRequest::Editor { file_name, content } => {
                self.edit(&session, &mut stream, file_name, content).await
            }
        };
        if matches!(reply, HelperReply::Cancelled) {
            session.is_cancelled.store(true, Ordering::Relaxed);
        }
        let _ = protocol::send(&mut stream, &reply).await;
    }

    async fn ask_password(
        &self,
        session: &Session,
        stream: &mut (impl AsyncRead + Unpin),
        prompt: &str,
        mut question: Question,
        is_from_git: bool,
    ) -> HelperReply {
        if let Some(credential) = &question.credential
            && !session.expects(credential, is_from_git).await
        {
            // Not even remembered: the text would choose which secret to replace.
            question.credential = None;
        }
        let is_retry = question
            .credential
            .as_ref()
            .is_some_and(|credential| crate::lock(&session.answered).contains(credential));
        if let Some(credential) = &question.credential {
            if is_retry {
                crate::lock(&session.to_store).retain(|(other, ..)| other != credential);
                let refused = {
                    let mut from_vault = crate::lock(&session.from_vault);
                    let count = from_vault.len();
                    from_vault.retain(|other| other != credential);
                    from_vault.len() < count
                };
                if refused {
                    let _ = self.vault.forget(credential).await;
                }
            } else {
                crate::lock(&session.answered).push(credential.clone());
                // Without a keyring, the user is simply asked.
                if let Ok(Some(secret)) = self.vault.get(credential).await {
                    crate::lock(&session.from_vault).push(credential.clone());
                    return HelperReply::Answer {
                        text: secret.reveal().to_owned(),
                    };
                }
            }
        }

        if session.audience == Audience::Nobody {
            return HelperReply::Cancelled;
        }

        let Question {
            kind,
            host,
            username,
            key_path,
            fingerprint,
            credential,
        } = question;
        let id = PromptId::new();
        let request = AppEvent::PromptRequest(PromptRequest {
            id: id.clone(),
            repo_id: session.repo_id.clone(),
            op_id: session.op_id.clone(),
            kind,
            message: git_core::runner::redact(prompt.trim()),
            host,
            username,
            key_path,
            fingerprint,
            can_remember: credential.is_some(),
            is_retry,
        });
        let answer = match self.wait(id, request, stream, self.limits.prompt).await {
            Some(Reply::Prompt(answer)) => answer,
            _ => return HelperReply::Cancelled,
        };
        match answer {
            PromptAnswer::Value { value, remember } => {
                if value.reveal().contains(['\n', '\r', '\0']) {
                    return HelperReply::Cancelled;
                }
                let text = value.reveal().to_owned();
                if let Some(credential) = credential
                    && remember != Remember::No
                {
                    crate::lock(&session.to_store).push((credential, value, remember));
                }
                HelperReply::Answer { text }
            }
            PromptAnswer::Confirm { accepted: true } => HelperReply::Answer {
                text: "yes".to_owned(),
            },
            PromptAnswer::Confirm { accepted: false } if kind == PromptKind::HostKey => {
                session.is_cancelled.store(true, Ordering::Relaxed);
                HelperReply::Answer {
                    text: "no".to_owned(),
                }
            }
            PromptAnswer::Confirm { accepted: false } | PromptAnswer::Cancel => {
                HelperReply::Cancelled
            }
        }
    }

    async fn edit(
        &self,
        session: &Session,
        stream: &mut (impl AsyncRead + Unpin),
        file_name: String,
        content: String,
    ) -> HelperReply {
        let file = EditorFile::from_name(&file_name);
        let (prepared, otherwise) = match &mut *crate::lock(&session.editor) {
            Some(plan) => (plan.take(file), plan.otherwise),
            None => (None, EditorFallback::Keep),
        };
        if let Some(text) = prepared {
            return HelperReply::Answer { text };
        }
        match otherwise {
            EditorFallback::Keep => return HelperReply::Answer { text: content },
            EditorFallback::Cancel => return HelperReply::Cancelled,
            EditorFallback::Ask => {}
        }
        let id = PromptId::new();
        let request = AppEvent::EditorRequest(EditorRequest {
            id: id.clone(),
            repo_id: session.repo_id.clone(),
            op_id: session.op_id.clone(),
            file,
            file_name,
            content,
        });
        match self.wait(id, request, stream, self.limits.editor).await {
            Some(Reply::Editor(Some(text))) => HelperReply::Answer { text },
            _ => HelperReply::Cancelled,
        }
    }

    /// Sends a question to the UI and waits for the answer, unless the helper disappears.
    async fn wait(
        &self,
        id: PromptId,
        request: AppEvent,
        stream: &mut (impl AsyncRead + Unpin),
        limit: Duration,
    ) -> Option<Reply> {
        let (sender, receiver) = oneshot::channel();
        let waiting = Waiting {
            sender,
            request: request.clone(),
        };
        crate::lock(&self.waiting).insert(id.clone(), waiting);
        self.sink.emit(request);

        // The helper sends nothing more: reading ends when it does.
        let mut nothing = [0];
        let (reply, outcome) = tokio::select! {
            reply = receiver => match reply {
                Ok(Reply::Prompt(PromptAnswer::Cancel) | Reply::Editor(None)) => {
                    (None, PromptOutcome::Cancelled)
                }
                Ok(reply) => (Some(reply), PromptOutcome::Answered),
                Err(_) => (None, PromptOutcome::Abandoned),
            },
            _ = stream.read(&mut nothing) => (None, PromptOutcome::Abandoned),
            () = tokio::time::sleep(limit) => (None, PromptOutcome::Expired),
        };
        crate::lock(&self.waiting).remove(&id);
        self.sink
            .emit(AppEvent::PromptClosed(PromptClosed { id, outcome }));
        reply
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_editor_command_is_quoted_for_a_shell() {
        let command = editor_command(Path::new("/opt/it's here/jsi-git"));
        assert_eq!(command, r"'/opt/it'\''s here/jsi-git' --editor");
    }

    #[test]
    fn prepared_contents_are_used_in_order() {
        let mut plan = EditorPlan::new(EditorFallback::Keep)
            .with(EditorFile::RebaseTodo, "todo")
            .with(EditorFile::CommitMessage, "one")
            .with(EditorFile::CommitMessage, "two");
        assert_eq!(plan.take(EditorFile::CommitMessage).as_deref(), Some("one"));
        assert_eq!(plan.take(EditorFile::RebaseTodo).as_deref(), Some("todo"));
        assert_eq!(plan.take(EditorFile::RebaseTodo), None);
        assert_eq!(plan.take(EditorFile::CommitMessage).as_deref(), Some("two"));
    }

    #[test]
    fn answers_are_not_printed() {
        let answer: PromptAnswer =
            serde_json::from_str(r#"{"type":"value","value":"hunter2"}"#).unwrap();
        assert!(!format!("{answer:?}").contains("hunter2"));
    }
}
