import type { UndoEntry } from "../types";
import { type MockRepo, undoEntry } from "./data";

/** What Undo brings back. Configuration, such as the remotes, is not part of it. */
type State = Pick<MockRepo, "commits" | "branches" | "tags" | "stashes" | "files" | "summary">;

const states = new WeakMap<UndoEntry, State>();

const read = (repo: MockRepo): State => {
  const { branches, tags, stashes, files, summary } = repo;
  // Commits are replaced, never changed, and there can be many.
  return { commits: repo.commits, ...structuredClone({ branches, tags, stashes, files, summary }) };
};

/** Takes a restore point. Call it before changing anything. */
export function restorePoint(repo: MockRepo, operation: string, detail: string | null): void {
  const entry = undoEntry(operation, detail);
  states.set(entry, read(repo));
  repo.undo.unshift(entry);
  repo.redo.length = 0;
}

/** Goes back to the state kept with `target`, and keeps the current one with `entry`, to redo. */
export function swapState(repo: MockRepo, target: UndoEntry, entry: UndoEntry): void {
  const before = states.get(target);
  if (!before) return;
  states.set(entry, read(repo));
  Object.assign(repo, before);
}
