//! Killing a command along with everything it started: ssh, remote helpers, hooks.

use std::io;

use tokio::process::{Child, Command};

pub(super) use platform::Group;

pub(super) fn configure(command: &mut Command) {
    platform::configure(command);
}

/// Kills the group when dropped, unless the command ended normally. This covers a future that is
/// dropped before completion.
pub(super) struct KillGuard {
    pub group: Group,
    pub armed: bool,
}

impl KillGuard {
    pub fn new(child: &Child) -> io::Result<Self> {
        Ok(Self {
            group: Group::of(child)?,
            armed: true,
        })
    }
}

impl Drop for KillGuard {
    fn drop(&mut self) {
        if self.armed {
            self.group.kill();
        }
    }
}

#[cfg(unix)]
#[allow(unsafe_code)]
mod platform {
    use super::*;

    pub fn configure(command: &mut Command) {
        // SAFETY: `setsid` is async-signal-safe and the closure does not allocate.
        unsafe {
            command.pre_exec(|| {
                // A new session is a new process group, and has no terminal: when the app was
                // started from one, ssh and gpg cannot prompt there and block.
                if libc::setsid() == -1 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }

    /// A process group, whose id is the process id of the command.
    pub struct Group(libc::pid_t);

    impl Group {
        pub fn of(child: &Child) -> io::Result<Self> {
            child
                .id()
                .and_then(|id| libc::pid_t::try_from(id).ok())
                .map(Self)
                .ok_or_else(|| io::Error::other("the command already ended"))
        }

        /// Asks to stop, so that git removes its lock files.
        pub fn terminate(&self) {
            self.signal(libc::SIGTERM);
        }

        pub fn kill(&self) {
            self.signal(libc::SIGKILL);
        }

        fn signal(&self, signal: libc::c_int) {
            // SAFETY: no memory is involved. Fails harmlessly if the group is gone.
            unsafe {
                libc::killpg(self.0, signal);
            }
        }
    }
}

#[cfg(windows)]
#[allow(unsafe_code)]
mod platform {
    use std::{
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
        ptr,
    };

    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, TerminateJobObject,
    };

    use super::*;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    pub fn configure(command: &mut Command) {
        command.creation_flags(CREATE_NO_WINDOW);
    }

    /// A job object, which the children of the command join automatically. `None` if the command
    /// ended before it could be assigned to the job: there is nothing left to kill then.
    pub struct Group(Option<OwnedHandle>);

    impl Group {
        pub fn of(child: &Child) -> io::Result<Self> {
            let process = child
                .raw_handle()
                .ok_or_else(|| io::Error::other("the command already ended"))?;
            // SAFETY: null pointers ask for default security and no name. The returned handle is
            // checked, then owned. `process` is valid while `child` is.
            unsafe {
                let job = CreateJobObjectW(ptr::null(), ptr::null());
                if job.is_null() {
                    return Err(io::Error::last_os_error());
                }
                let job = OwnedHandle::from_raw_handle(job);
                let assigned = AssignProcessToJobObject(job.as_raw_handle(), process) != 0;
                Ok(Self(assigned.then_some(job)))
            }
        }

        /// Windows has no polite request for a process without a window.
        pub fn terminate(&self) {
            self.kill();
        }

        pub fn kill(&self) {
            if let Some(job) = &self.0 {
                // SAFETY: the handle is owned by `self`.
                unsafe {
                    TerminateJobObject(job.as_raw_handle(), 1);
                }
            }
        }
    }
}
