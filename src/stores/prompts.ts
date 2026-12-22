import { create } from "zustand";
import type { EditorRequest } from "@/bindings/EditorRequest";
import type { PromptRequest } from "@/bindings/PromptRequest";
import { subscribe } from "@/ipc/events";
import { listPrompts } from "@/ipc/prompt";

export type Question =
  | { type: "prompt"; id: string; request: PromptRequest }
  | { type: "editor"; id: string; request: EditorRequest };

interface PromptsState {
  /** Oldest first: the first one is on screen. Never holds an answer. */
  questions: Question[];
  add: (question: Question) => void;
  remove: (id: string) => void;
}

/** What git waits for the user to answer. */
export const usePrompts = create<PromptsState>((set) => ({
  questions: [],
  add: (question) =>
    set(({ questions }) =>
      questions.some(({ id }) => id === question.id) ? {} : { questions: [...questions, question] },
    ),
  remove: (id) => set(({ questions }) => ({ questions: questions.filter((question) => question.id !== id) })),
}));

/** Connects the questions of the backend to the store. Called once at startup. */
export async function watchPrompts(): Promise<void> {
  const { add, remove } = usePrompts.getState();
  subscribe("prompt:request", (request) => add({ type: "prompt", id: request.id, request }));
  subscribe("editor:request", (request) => add({ type: "editor", id: request.id, request }));
  subscribe("prompt:closed", ({ id }) => remove(id));
  // Those asked before the page could listen.
  const { prompts, editors } = await listPrompts();
  for (const request of prompts) add({ type: "prompt", id: request.id, request });
  for (const request of editors) add({ type: "editor", id: request.id, request });
}
