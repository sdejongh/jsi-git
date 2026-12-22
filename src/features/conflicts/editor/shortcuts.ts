import { matchesBinding } from "@/app/shortcuts/bindings";
import type { SimpleChoice } from "../model/regions";
import type { ActiveEditor } from "../store";

/** The keys of the editor, used by the palette commands and, while typing, by the editor itself. */
export const bindings = {
  next: "alt+arrowdown",
  previous: "alt+arrowup",
  ours: "alt+1",
  theirs: "alt+2",
  oursThenTheirs: "alt+3",
  theirsThenOurs: "alt+4",
  base: "alt+5",
  neither: "alt+0",
  finish: "mod+enter",
} as const;

const choices = [
  "ours",
  "theirs",
  "oursThenTheirs",
  "theirsThenOurs",
  "base",
  "neither",
] as const satisfies SimpleChoice[];

/** Runs the action of a key, and tells whether there was one. */
export function runEditorKey(
  event: KeyboardEvent,
  editor: Pick<ActiveEditor, "choose" | "move" | "finish">,
): boolean {
  if (matchesBinding(event, bindings.next)) editor.move(1);
  else if (matchesBinding(event, bindings.previous)) editor.move(-1);
  else if (matchesBinding(event, bindings.finish)) editor.finish();
  else {
    const choice = choices.find((item) => matchesBinding(event, bindings[item]));
    if (!choice) return false;
    editor.choose(choice);
  }
  return true;
}
