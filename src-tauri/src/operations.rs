//! Runs operations: one write at a time per repository, reads in parallel, with progress,
//! cancellation and a clean stop.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use git_core::runner::{CommandMode, Progress};
use serde::Serialize;
use tokio::sync::Semaphore;
use tokio_util::{sync::CancellationToken, task::TaskTracker};
use ts_rs::TS;

use crate::{
    error::{AppError, AppErrorKind, AppResult},
    events::{AppEvent, EventSink},
    ids::{OpId, RepoId},
    locks::LockFiles,
};

/// Reads of one repository running at the same time. Each one is a process.
const READS_PER_REPO: usize = 6;
const READS: usize = 24;

const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);

/// How long to wait for the operations to stop when the app closes. The runner kills git after two
/// seconds.
const SHUTDOWN_LIMIT: Duration = Duration::from_secs(6);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum OpStatus {
    /// Waits for another operation on the same repository.
    Queued,
    Running,
    Succeeded,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OpInfo {
    pub op_id: OpId,
    pub repo_id: Option<RepoId>,
    /// Name of the command the UI called, such as `stage_paths`.
    pub name: String,
    pub status: OpStatus,
    /// Milliseconds since the Unix epoch.
    pub started_at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct OpProgress {
    pub op_id: OpId,
    pub repo_id: Option<RepoId>,
    #[serde(flatten)]
    #[ts(flatten)]
    pub progress: Progress,
}

/// What an operation works on.
#[derive(Debug, Clone)]
pub struct Target {
    pub repo_id: RepoId,
    pub git_dir: PathBuf,
    /// Shared by the worktrees of a repository, which cannot be written at the same time either.
    pub common_dir: PathBuf,
}

pub struct OpRequest {
    /// `None` for an operation without a repository yet, such as a clone.
    pub target: Option<Target>,
    /// Those without an id are not announced, and cannot be cancelled.
    pub op_id: Option<OpId>,
    pub name: &'static str,
    pub mode: CommandMode,
}

/// Given to a running operation.
pub struct OpContext {
    pub cancel: CancellationToken,
    sink: Arc<dyn EventSink>,
    op_id: Option<OpId>,
    repo_id: Option<RepoId>,
}

impl OpContext {
    /// Sends the progress of an operation that has an id, at a pace the UI can follow.
    pub fn progress_sink(&self) -> Option<impl Fn(Progress) + Send + Sync + 'static> {
        let op_id = self.op_id.clone()?;
        let repo_id = self.repo_id.clone();
        let sink = self.sink.clone();
        let last: Mutex<Option<(Instant, String)>> = Mutex::new(None);
        Some(move |progress: Progress| {
            {
                let mut last = crate::lock(&last);
                let is_new = last.as_ref().is_none_or(|(time, phase)| {
                    time.elapsed() >= PROGRESS_INTERVAL || *phase != progress.phase
                });
                if !is_new && !progress.done {
                    return;
                }
                *last = Some((Instant::now(), progress.phase.clone()));
            }
            sink.emit(AppEvent::OpProgress(OpProgress {
                op_id: op_id.clone(),
                repo_id: repo_id.clone(),
                progress,
            }));
        })
    }
}

struct Gate {
    write: Semaphore,
    reads: Semaphore,
}

struct Running {
    info: OpInfo,
    cancel: CancellationToken,
}

pub struct Operations {
    sink: Arc<dyn EventSink>,
    /// By common directory.
    gates: Mutex<HashMap<PathBuf, Arc<Gate>>>,
    running: Mutex<HashMap<OpId, Running>>,
    reads: Semaphore,
    /// Cancels everything.
    shutdown: CancellationToken,
    tasks: TaskTracker,
}

impl Operations {
    pub fn new(sink: Arc<dyn EventSink>) -> Self {
        Self {
            sink,
            gates: Mutex::default(),
            running: Mutex::default(),
            reads: Semaphore::new(READS),
            shutdown: CancellationToken::new(),
            tasks: TaskTracker::new(),
        }
    }

    /// Runs an operation when its turn comes.
    pub async fn run<T, F>(
        &self,
        request: OpRequest,
        operation: impl FnOnce(OpContext) -> F,
    ) -> AppResult<T>
    where
        F: Future<Output = AppResult<T>>,
    {
        let OpRequest {
            target,
            op_id,
            name,
            mode,
        } = request;
        if self.shutdown.is_cancelled() {
            return Err(shutting_down());
        }
        // Counts as running until the end of this function, or until its future is dropped.
        let _running = self.tasks.token();
        let cancel = self.shutdown.child_token();
        let repo_id = target.as_ref().map(|target| target.repo_id.clone());
        let registration = match &op_id {
            Some(op_id) => {
                let info = OpInfo {
                    op_id: op_id.clone(),
                    repo_id: repo_id.clone(),
                    name: name.to_owned(),
                    status: OpStatus::Queued,
                    started_at: now(),
                };
                Some(self.register(info, cancel.clone())?)
            }
            None => None,
        };

        let result = async {
            let gate = target.as_ref().map(|target| self.gate(&target.common_dir));
            let waiting = async {
                match (&gate, mode) {
                    (Some(gate), CommandMode::Write) => {
                        Ok((None, Some(gate.write.acquire().await?)))
                    }
                    (Some(gate), CommandMode::Read) => {
                        let own = gate.reads.acquire().await?;
                        Ok((Some(self.reads.acquire().await?), Some(own)))
                    }
                    (None, _) => Ok((None, None)),
                }
            };
            let permits: Result<_, tokio::sync::AcquireError> = tokio::select! {
                biased;
                () = cancel.cancelled() => return Err(AppError::cancelled()),
                permits = waiting => permits,
            };
            let _permits = permits.map_err(|_| shutting_down())?;
            if let Some(registration) = &registration {
                registration.set_status(OpStatus::Running);
            }

            let locks = match (&target, mode) {
                (Some(target), CommandMode::Write) => {
                    Some(LockFiles::find(&target.git_dir, &target.common_dir))
                }
                _ => None,
            };
            let result = operation(OpContext {
                cancel: cancel.clone(),
                sink: self.sink.clone(),
                op_id: op_id.clone(),
                repo_id,
            })
            .await;
            if let Some(locks) = locks
                && cancel.is_cancelled()
            {
                // Git removes its own when it is asked to stop, but not when it is killed.
                locks.remove_new_ones().await;
            }
            result
        }
        .await;

        if let Some(registration) = registration {
            registration.set_status(match &result {
                Ok(_) => OpStatus::Succeeded,
                Err(error) if error.is_cancelled() => OpStatus::Cancelled,
                Err(_) => OpStatus::Failed,
            });
        }
        result
    }

    /// Asks an operation to stop. Does nothing if it already ended.
    pub fn cancel(&self, op_id: &OpId) {
        if let Some(running) = crate::lock(&self.running).get(op_id) {
            running.cancel.cancel();
        }
    }

    /// The operations in progress, oldest first.
    pub fn list(&self) -> Vec<OpInfo> {
        let mut list: Vec<OpInfo> = crate::lock(&self.running)
            .values()
            .map(|running| running.info.clone())
            .collect();
        list.sort_by(|a, b| (a.started_at, &a.op_id).cmp(&(b.started_at, &b.op_id)));
        list
    }

    /// Stops everything, and waits until git has stopped.
    pub async fn shut_down(&self) {
        self.shutdown.cancel();
        self.tasks.close();
        let _ = tokio::time::timeout(SHUTDOWN_LIMIT, self.tasks.wait()).await;
    }

    fn gate(&self, common_dir: &Path) -> Arc<Gate> {
        crate::lock(&self.gates)
            .entry(common_dir.to_owned())
            .or_insert_with(|| {
                Arc::new(Gate {
                    write: Semaphore::new(1),
                    reads: Semaphore::new(READS_PER_REPO),
                })
            })
            .clone()
    }

    fn register(&self, info: OpInfo, cancel: CancellationToken) -> AppResult<Registration<'_>> {
        let op_id = info.op_id.clone();
        {
            let mut running = crate::lock(&self.running);
            if running.contains_key(&op_id) {
                return Err(AppError::new(
                    AppErrorKind::DuplicateOperation,
                    format!("operation '{op_id}' is already running"),
                ));
            }
            let info = info.clone();
            running.insert(op_id.clone(), Running { info, cancel });
        }
        self.sink.emit(AppEvent::OpState(info));
        Ok(Registration {
            operations: self,
            op_id,
        })
    }
}

/// Removes the operation from the list when dropped.
struct Registration<'a> {
    operations: &'a Operations,
    op_id: OpId,
}

impl Registration<'_> {
    fn set_status(&self, status: OpStatus) {
        let info = {
            let mut running = crate::lock(&self.operations.running);
            let Some(running) = running.get_mut(&self.op_id) else {
                return;
            };
            running.info.status = status;
            running.info.clone()
        };
        self.operations.sink.emit(AppEvent::OpState(info));
    }
}

impl Drop for Registration<'_> {
    fn drop(&mut self) {
        let running = crate::lock(&self.operations.running).remove(&self.op_id);
        // The future was dropped before the end.
        if let Some(Running { mut info, .. }) = running
            && matches!(info.status, OpStatus::Queued | OpStatus::Running)
        {
            info.status = OpStatus::Cancelled;
            self.operations.sink.emit(AppEvent::OpState(info));
        }
    }
}

fn shutting_down() -> AppError {
    AppError::new(AppErrorKind::ShuttingDown, "the app is closing")
}

pub fn now() -> u64 {
    let now = SystemTime::now().duration_since(UNIX_EPOCH);
    u64::try_from(now.unwrap_or_default().as_millis()).unwrap_or(u64::MAX)
}
