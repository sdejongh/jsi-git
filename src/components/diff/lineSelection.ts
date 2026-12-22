/** Which changed lines are selected. Pure rules, shared by the mouse and the keyboard. */
import type { FileDiff } from "@/bindings/FileDiff";
import type { HunkSelection } from "@/bindings/HunkSelection";
import { hunkOf, type LineModel } from "./model";
import type { Side } from "./types";

export interface LineSelection {
  /** Ids of the selected lines. Never a context line. */
  ids: ReadonlySet<number>;
  /** Where a range starts, for Shift and for dragging. */
  anchor: number | null;
  /** What was selected before the range, to shrink it as well as extend it. */
  base: ReadonlySet<number>;
  /** Whether the range adds lines, or removes them because it started on a selected one. */
  adding: boolean;
}

const none: ReadonlySet<number> = new Set();
export const emptyLineSelection: LineSelection = { ids: none, anchor: null, base: none, adding: true };

const isChanged = (model: LineModel, id: number) => {
  const kind = model.lines[id]?.kind;
  return kind === "added" || kind === "deleted";
};

function withRange(
  model: LineModel,
  { base, adding }: Pick<LineSelection, "base" | "adding">,
  from: number,
  to: number,
  side: Side | null,
): ReadonlySet<number> {
  const ids = new Set(base);
  const skipped = side === "old" ? "added" : side === "new" ? "deleted" : null;
  for (let id = Math.min(from, to); id <= Math.max(from, to); id++) {
    if (!isChanged(model, id) || model.lines[id]?.kind === skipped) continue;
    if (adding) ids.add(id);
    else ids.delete(id);
  }
  return ids;
}

/** A click, or Space: selects the line, or removes it. A range can start from there. */
export function startRange(
  model: LineModel,
  selection: LineSelection,
  id: number,
  adding = !selection.ids.has(id),
): LineSelection {
  const range = { base: selection.ids, adding };
  return { ...range, anchor: id, ids: withRange(model, range, id, id, null) };
}

/**
 * Shift, or the mouse dragged: covers everything from the start of the range. Side by side, `side` limits it
 * to the column where it started.
 */
export function extendRange(
  model: LineModel,
  selection: LineSelection,
  id: number,
  side: Side | null = null,
): LineSelection {
  const { anchor } = selection;
  if (anchor === null) return startRange(model, selection, id, true);
  return { ...selection, ids: withRange(model, selection, anchor, id, side) };
}

/** Moving elsewhere ends the range and keeps what is selected. */
export function endRange(selection: LineSelection): LineSelection {
  return selection.anchor === null ? selection : { ...selection, anchor: null };
}

export function selectedInHunk(model: LineModel, { ids }: LineSelection, hunk: number): number {
  const start = model.starts[hunk] ?? 0;
  const length = model.hunks[hunk]?.lines.length ?? 0;
  if (ids.size === 0) return 0;
  let count = 0;
  for (let id = start; id < start + length; id++) if (ids.has(id)) count++;
  return count;
}

/** Selects every change of a block, or none if they all were. */
export function toggleHunk(model: LineModel, selection: LineSelection, hunk: number): LineSelection {
  const start = model.starts[hunk];
  const length = model.hunks[hunk]?.lines.length;
  if (start === undefined || !length) return selection;
  const adding = selectedInHunk(model, selection, hunk) < (model.changes[hunk] ?? 0);
  const ids = withRange(model, { base: selection.ids, adding }, start, start + length - 1, null);
  return { ids, anchor: null, base: none, adding: true };
}

export function selectAllLines(model: LineModel): LineSelection {
  const range = { base: none, adding: true };
  return { ...emptyLineSelection, ids: withRange(model, range, 0, model.lines.length - 1, null) };
}

/** What git-core expects: line indices in each hunk, or the hunk alone when all its changes are selected. */
export function toHunkSelections(model: LineModel, ids: ReadonlySet<number>): HunkSelection[] {
  const byHunk = new Map<number, number[]>();
  for (const id of [...ids].sort((a, b) => a - b)) {
    if (!isChanged(model, id)) continue;
    const hunk = hunkOf(model, id);
    const line = id - (model.starts[hunk] as number);
    const lines = byHunk.get(hunk);
    if (lines) lines.push(line);
    else byHunk.set(hunk, [line]);
  }
  return [...byHunk].map(([hunk, lines]) =>
    lines.length === model.changes[hunk] ? { hunk } : { hunk, lines },
  );
}

/**
 * Finds the selected lines again after the file or the options changed: same kind, number, text and line
 * ending. All or nothing: half of a selection would be acted on without the user having chosen it.
 */
export function carrySelection(
  before: { diff: FileDiff; model: LineModel; selection: LineSelection },
  after: { diff: FileDiff; model: LineModel },
): LineSelection {
  if (before.selection.ids.size === 0) return emptyLineSelection;
  if (before.diff.path !== after.diff.path) return emptyLineSelection;
  const same = before.diff.fingerprint === after.diff.fingerprint;
  if (same && before.model.lines.length === after.model.lines.length) return before.selection;

  const identity = (model: LineModel, id: number) => {
    const line = model.lines[id];
    return line && `${line.kind} ${line.oldLine ?? line.newLine} ${line.ending} ${line.text}`;
  };
  const wanted = new Set([...before.selection.ids].map((id) => identity(before.model, id)));
  const ids = new Set<number>();
  for (let id = 0; id < after.model.lines.length; id++) {
    if (isChanged(after.model, id) && wanted.has(identity(after.model, id))) ids.add(id);
  }
  return ids.size === wanted.size ? { ...emptyLineSelection, ids } : emptyLineSelection;
}
