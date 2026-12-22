//! Sending the lines of a running program to the UI, as `console:output`.

use std::{sync::Mutex, time::Duration};

use super::console::{ConsoleOutput, ConsoleStream};
use crate::{
    events::{AppEvent, EventSink},
    ids::OpId,
};

const FLUSH_INTERVAL: Duration = Duration::from_millis(50);

/// Lines not sent yet.
#[derive(Default)]
pub struct Lines(Mutex<String>);

impl Lines {
    pub fn push(&self, line: &str) {
        let mut text = crate::lock(&self.0);
        text.push_str(line);
        text.push('\n');
    }

    /// Runs the program that pushes lines here, and sends them as they come.
    pub async fn forward<T>(
        &self,
        sink: &dyn EventSink,
        op_id: &OpId,
        running: impl Future<Output = T>,
    ) -> T {
        let flush = || {
            let text = std::mem::take(&mut *crate::lock(&self.0));
            if !text.is_empty() {
                sink.emit(AppEvent::ConsoleOutput(ConsoleOutput {
                    op_id: op_id.clone(),
                    // Programs run by git mostly use one stream for everything.
                    stream: ConsoleStream::Stdout,
                    text,
                }));
            }
        };
        tokio::pin!(running);
        let result = loop {
            tokio::select! {
                result = &mut running => break result,
                () = tokio::time::sleep(FLUSH_INTERVAL) => flush(),
            }
        };
        flush();
        result
    }
}
