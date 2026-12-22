import { create } from "zustand";
import type { ConsoleOutput } from "@/bindings/ConsoleOutput";
import { subscribe } from "@/ipc/events";
import type { RepoId } from "@/ipc/types";

export interface ConsoleEntry {
  opId: string;
  repoId: RepoId;
  /** As it was typed. */
  line: string;
  output: Pick<ConsoleOutput, "stream" | "text">[];
  /** Null while it runs, or when it could not start. */
  exitCode: number | null;
  status: "running" | "done" | "cancelled" | "failed";
  /** Said by the application, not by git. */
  note: string | null;
}

/** The backend sends at most 8 MiB for one command; the page keeps the end of it. */
const maxCharacters = 400_000;
const maxEntries = 50;

/** What was run in the console, oldest first. It lasts as long as the window. */
export const useConsole = create<{ entries: ConsoleEntry[] }>(() => ({ entries: [] }));

export function addEntry(entry: Pick<ConsoleEntry, "opId" | "repoId" | "line">): void {
  const added: ConsoleEntry = { ...entry, output: [], exitCode: null, status: "running", note: null };
  useConsole.setState(({ entries }) => ({ entries: [...entries.slice(1 - maxEntries), added] }));
}

export function changeEntry(opId: string, change: (entry: ConsoleEntry) => Partial<ConsoleEntry>): void {
  useConsole.setState(({ entries }) => ({
    entries: entries.map((entry) => (entry.opId === opId ? { ...entry, ...change(entry) } : entry)),
  }));
}

function append({ output }: ConsoleEntry, { stream, text }: ConsoleOutput): Pick<ConsoleEntry, "output"> {
  const last = output.at(-1);
  const joined =
    last?.stream === stream
      ? [...output.slice(0, -1), { stream, text: last.text + text }]
      : [...output, { stream, text }];
  let size = joined.reduce((sum, part) => sum + part.text.length, 0);
  while (size > maxCharacters) {
    const [first, ...others] = joined;
    if (!first) break;
    const excess = size - maxCharacters;
    if (first.text.length > excess) {
      joined[0] = { ...first, text: first.text.slice(excess) };
      break;
    }
    size -= first.text.length;
    joined.splice(0, joined.length, ...others);
  }
  return { output: joined };
}

/** Called once at startup. */
export function watchConsole(): void {
  subscribe("console:output", (payload) => changeEntry(payload.opId, (entry) => append(entry, payload)));
}
