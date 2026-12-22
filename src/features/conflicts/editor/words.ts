import { presentableDiff } from "@codemirror/merge";
import type { Conflict } from "../model/regions";
import type { Side } from "../model/sides";

export interface TextRange {
  from: number;
  to: number;
}

/** Above this share of changed text, marks would cover everything and show nothing. */
const tooMuch = 0.8;

/** The words of a text that are not in the original one. */
export function changedWords(original: string, text: string): TextRange[] {
  if (original.trim() === "" || text === "") return [];
  const ranges = presentableDiff(original, text, { scanLimit: 500, timeout: 50 })
    .filter((change) => change.toB > change.fromB)
    .map((change) => ({ from: change.fromB, to: change.toB }));
  const changed = ranges.reduce((sum, range) => sum + range.to - range.from, 0);
  return changed > text.length * tooMuch ? [] : ranges;
}

/** What a side changed, compared to the original lines, or to the other side when there are none. */
export function sideChanges(conflict: Conflict, side: Side): TextRange[] {
  const other = side === "ours" ? conflict.theirs : conflict.ours;
  return changedWords(conflict.base || other, conflict[side]);
}
