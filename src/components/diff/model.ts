/** Turns a difference into the rows on screen. Pure, so that it can be tested without rendering. */
import type { CombinedHunk } from "@/bindings/CombinedHunk";
import type { CombinedLine } from "@/bindings/CombinedLine";
import type { DiffHunk } from "@/bindings/DiffHunk";
import type { DiffLine } from "@/bindings/DiffLine";
import type { LineEnding } from "@/bindings/LineEnding";
import { type ContextRange, type LineAnchorKey, lineAnchorKey } from "./types";

/** Every line of a difference has an id: its position, counting all hunks. */
export interface LineModel {
  hunks: readonly DiffHunk[];
  lines: readonly DiffLine[];
  /** Id of the first line of each hunk. */
  starts: readonly number[];
  /** Number of changed lines of each hunk. */
  changes: readonly number[];
  /** Whether each hunk changes line endings, which would otherwise look like identical lines. */
  endingChanges: readonly boolean[];
  additions: number;
  deletions: number;
  /** Characters of code. */
  length: number;
}

export function createModel(hunks: readonly DiffHunk[]): LineModel {
  const lines: DiffLine[] = [];
  const starts: number[] = [];
  const changes: number[] = [];
  const endingChanges: boolean[] = [];
  let additions = 0;
  let deletions = 0;
  let length = 0;
  for (const hunk of hunks) {
    starts.push(lines.length);
    const before = additions + deletions;
    const endings = { added: new Set<LineEnding>(), deleted: new Set<LineEnding>() };
    for (const line of hunk.lines) {
      lines.push(line);
      length += line.text.length;
      if (line.kind === "added") additions++;
      else if (line.kind === "deleted") deletions++;
      if (line.kind !== "context" && line.ending !== "none") endings[line.kind].add(line.ending);
    }
    changes.push(additions + deletions - before);
    const { added, deleted } = endings;
    const isSame = added.size === deleted.size && [...added].every((ending) => deleted.has(ending));
    endingChanges.push(added.size > 0 && deleted.size > 0 && !isSame);
  }
  return { hunks, lines, starts, changes, endingChanges, additions, deletions, length };
}

/** Index of the hunk that contains a line. */
export function hunkOf({ starts }: LineModel, id: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if ((starts[middle] as number) <= id) low = middle;
    else high = middle - 1;
  }
  return low;
}

/* ------------------------------------------------------------- hidden context */

/** Lines read since the difference was displayed, next to the hunk before and to the hunk after. */
export interface Revealed {
  top: readonly string[];
  bottom: readonly string[];
  /** The end of the file was reached. Only for the gap after the last hunk. */
  ended?: boolean;
}

/** Unchanged lines between two hunks, before the first or after the last. */
export interface Gap {
  /** Index of the hunk that follows; the number of hunks for the gap at the end. */
  index: number;
  oldStart: number;
  newStart: number;
  /** Null for the last gap: a difference does not say how long the file is. */
  count: number | null;
}

/** How many lines are revealed at once. */
export const REVEAL_STEP = 20;

/** When a range is empty, git gives the line before it. */
const firstLine = (start: number, count: number) => (count === 0 ? start + 1 : start);

export function gapBefore(hunks: readonly DiffHunk[], index: number): Gap {
  const previous = hunks[index - 1];
  const next = hunks[index];
  const oldStart = previous ? firstLine(previous.oldStart, previous.oldCount) + previous.oldCount : 1;
  const newStart = previous ? firstLine(previous.newStart, previous.newCount) + previous.newCount : 1;
  return {
    index,
    oldStart,
    newStart,
    count: next ? firstLine(next.newStart, next.newCount) - newStart : null,
  };
}

/** Whether unchanged lines may follow the last hunk: git printed as many as it was asked for. */
export function mayContinue(hunks: readonly DiffHunk[], contextLines: number): boolean {
  const lines = hunks.at(-1)?.lines ?? [];
  if (lines.at(-1)?.ending === "none") return false;
  let context = 0;
  while (context < lines.length && lines[lines.length - 1 - context]?.kind === "context") context++;
  return context >= contextLines && context < lines.length;
}

export type RevealFrom = "top" | "bottom" | "all";

/** What to read to reveal lines at the top (after the previous hunk) or the bottom (before the next). */
export function rangeToReveal(gap: Gap, revealed: Revealed | undefined, from: RevealFrom): ContextRange {
  const top = revealed?.top.length ?? 0;
  const hidden = gap.count === null ? Number.POSITIVE_INFINITY : hiddenIn(gap, revealed);
  const count = from === "all" ? hidden : Math.min(REVEAL_STEP, hidden);
  const skip = from === "bottom" ? top + hidden - count : top;
  return { oldStart: gap.oldStart + skip, newStart: gap.newStart + skip, count };
}

export function hiddenIn(gap: Gap, revealed: Revealed | undefined): number {
  if (gap.count === null) return revealed?.ended ? 0 : Number.POSITIVE_INFINITY;
  return Math.max(0, gap.count - (revealed?.top.length ?? 0) - (revealed?.bottom.length ?? 0));
}

/* ----------------------------------------------------------------------- rows */

export type DiffRow =
  | { type: "hunk"; key: string; hunk: number; gap: Gap; hidden: number }
  /** The control that reveals the lines after the last hunk. */
  | { type: "end"; key: string; gap: Gap }
  | { type: "line"; key: string; id: number }
  /** Side by side: the ids of the line on each side. A context line has the same twice. */
  | { type: "pair"; key: string; old: number | null; new: number | null }
  | { type: "context"; key: string; oldLine: number; newLine: number; block: string; index: number }
  | { type: "annotation"; key: string; old: LineAnchorKey | null; new: LineAnchorKey | null }
  | { type: "combinedHunk"; key: string; hunk: CombinedHunk }
  | { type: "combined"; key: string; line: CombinedLine; marker: ConflictMarker | null };

export interface RowOptions {
  split: boolean;
  /** Whether hidden lines can be revealed. */
  expandable: boolean;
  contextLines: number;
  revealed: ReadonlyMap<number, Revealed>;
  annotated: ReadonlySet<LineAnchorKey>;
}

/** Key of the lines revealed on one side of a gap, which are coloured together. */
export const contextBlock = (gap: number, part: "top" | "bottom") => `c${gap}${part}`;

export function buildRows(model: LineModel, options: RowOptions): DiffRow[] {
  const { hunks, lines, starts } = model;
  const { split, expandable, revealed, annotated } = options;
  const rows: DiffRow[] = [];

  const annotate = (key: string, oldLine: number | null, newLine: number | null) => {
    if (annotated.size === 0) return;
    const anchor = (side: "old" | "new", line: number | null) => {
      const anchorKey = line === null ? null : lineAnchorKey({ side, line });
      return anchorKey && annotated.has(anchorKey) ? anchorKey : null;
    };
    const [before, after] = [anchor("old", oldLine), anchor("new", newLine)];
    if (before || after) rows.push({ type: "annotation", key: `a${key}`, old: before, new: after });
  };
  const context = (gap: Gap, part: "top" | "bottom", texts: readonly string[]) => {
    const offset = part === "top" ? 0 : (gap.count ?? 0) - texts.length;
    texts.forEach((_, index) => {
      const oldLine = gap.oldStart + offset + index;
      const newLine = gap.newStart + offset + index;
      const key = `x${newLine}`;
      rows.push({ type: "context", key, oldLine, newLine, block: contextBlock(gap.index, part), index });
      annotate(key, oldLine, newLine);
    });
  };
  const single = (id: number) => {
    const { oldLine, newLine } = lines[id] as DiffLine;
    rows.push({ type: "line", key: `l${id}`, id });
    annotate(`l${id}`, oldLine, newLine);
  };
  const pair = (before: number | null, after: number | null) => {
    const key = `l${before ?? after}`;
    rows.push({ type: "pair", key, old: before, new: after });
    annotate(
      key,
      before === null ? null : (lines[before]?.oldLine ?? null),
      after === null ? null : (lines[after]?.newLine ?? null),
    );
  };

  hunks.forEach((hunk, index) => {
    const gap = gapBefore(hunks, index);
    const shown = revealed.get(index);
    if (shown) context(gap, "top", shown.top);
    rows.push({
      type: "hunk",
      key: `h${index}`,
      hunk: index,
      gap,
      hidden: expandable ? hiddenIn(gap, shown) : 0,
    });
    if (shown) context(gap, "bottom", shown.bottom);

    const start = starts[index] as number;
    const end = start + hunk.lines.length;
    if (!split) {
      for (let id = start; id < end; id++) single(id);
      return;
    }
    // Deleted lines face the added lines that follow them, as in `mark_words` in git-core.
    let id = start;
    while (id < end) {
      if (lines[id]?.kind === "context") {
        pair(id, id);
        id++;
        continue;
      }
      let middle = id;
      while (middle < end && lines[middle]?.kind === "deleted") middle++;
      let after = middle;
      while (after < end && lines[after]?.kind === "added") after++;
      const height = Math.max(middle - id, after - middle);
      for (let i = 0; i < height; i++) {
        pair(id + i < middle ? id + i : null, middle + i < after ? middle + i : null);
      }
      id = after;
    }
  });

  if (expandable && mayContinue(hunks, options.contextLines)) {
    const gap = gapBefore(hunks, hunks.length);
    const shown = revealed.get(hunks.length);
    if (shown) context(gap, "top", shown.top);
    if (!shown?.ended) rows.push({ type: "end", key: "end", gap });
  }
  return rows;
}

/** The row with this key. A line keeps its place when the layout changes, even if its row has another key. */
export function findRow(rows: readonly DiffRow[], key: string | null): number {
  if (key === null) return -1;
  const exact = rows.findIndex((row) => row.key === key);
  if (exact !== -1 || !key.startsWith("l")) return exact;
  const id = Number(key.slice(1));
  return rows.findIndex((row) => row.type === "pair" && (row.old === id || row.new === id));
}

/* ------------------------------------------------------------------ conflicts */

export type ConflictMarker = "ours" | "base" | "separator" | "theirs";

const markers: Record<string, ConflictMarker> = {
  "<": "ours",
  "|": "base",
  "=": "separator",
  ">": "theirs",
};

/** `<<<<<<<` and its siblings, which exist in neither side. */
export function conflictMarker({ sides, text }: CombinedLine): ConflictMarker | null {
  if (!sides.every((side) => side === "added")) return null;
  const match = /^([<|=>])\1{6}(?: |$)/.exec(text);
  return match?.[1] ? (markers[match[1]] ?? null) : null;
}

/** Where a line of a conflicted file comes from. */
export type Origin = "both" | "ours" | "theirs" | "neither" | "removed";

export function originOf({ sides }: CombinedLine): Origin {
  if (sides.includes("deleted")) return "removed";
  if (sides.every((side) => side === "added")) return "neither";
  // Unchanged compared with a side: it comes from there.
  if (!sides.includes("added")) return "both";
  return sides[0] === "context" ? "ours" : "theirs";
}

export function buildCombinedRows(hunks: readonly CombinedHunk[]): DiffRow[] {
  return hunks.flatMap((hunk, index) => [
    { type: "combinedHunk" as const, key: `h${index}`, hunk },
    ...hunk.lines.map((line, at) => ({
      type: "combined" as const,
      key: `m${index}.${at}`,
      line,
      marker: conflictMarker(line),
    })),
  ]);
}

/* ---------------------------------------------------------------------- width */

const plainText = /^[ -~]*$/;

/** Columns taken by a text in a monospaced font. Wide characters, such as Chinese ones, take two. */
export function columnsOf(text: string, tabSize: number): number {
  // Most lines. A regular expression is ten times faster than the loop, which counts for a huge file.
  if (plainText.test(text)) return text.length;
  let columns = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 9) columns += tabSize - (columns % tabSize);
    else if (code < 0x1100) columns++;
    // Both halves of a surrogate pair count for one: most are emoji, two columns wide.
    else columns += code >= 0xd800 && code <= 0xdfff ? 1 : 2;
  }
  return columns;
}
