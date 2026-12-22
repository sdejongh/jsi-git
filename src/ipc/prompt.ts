import type { OpenPrompts } from "@/bindings/OpenPrompts";
import type { PromptAnswer } from "@/bindings/PromptAnswer";
import { call } from "./client";

/** Questions that were asked before the interface could listen, such as before a reload. */
export const listPrompts = () => call<OpenPrompts>("prompt_list");
/** The answer can hold a secret: never store or log it. */
export const replyToPrompt = (promptId: string, answer: PromptAnswer) =>
  call<void>("prompt_reply", { promptId, answer });
/** Null refuses, which usually cancels the operation. */
export const replyToEditor = (promptId: string, content: string | null) =>
  call<void>("editor_reply", { promptId, content });
