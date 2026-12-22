//! Answers to the questions of git and ssh: see `prompt:request` and `editor:request`.

use super::State;
use crate::{
    error::AppResult,
    ids::PromptId,
    prompt::{OpenPrompts, PromptAnswer},
};

/// The questions waiting for an answer, for when the UI is loaded again.
#[tauri::command]
pub async fn prompt_list(state: State<'_>) -> AppResult<OpenPrompts> {
    Ok(state.prompts.open())
}

#[tauri::command]
pub async fn prompt_reply(
    state: State<'_>,
    prompt_id: PromptId,
    answer: PromptAnswer,
) -> AppResult<()> {
    state.prompts.reply(&prompt_id, answer)
}

/// Gives the new content of the file. `null` refuses, which usually cancels the operation.
#[tauri::command]
pub async fn editor_reply(
    state: State<'_>,
    prompt_id: PromptId,
    content: Option<String>,
) -> AppResult<()> {
    state.prompts.reply_editor(&prompt_id, content)
}
