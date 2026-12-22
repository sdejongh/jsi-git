import type { PatternSyntax } from "@/bindings/PatternSyntax";

export type Range = [start: number, end: number];

export interface Matching {
  pattern: string;
  syntax: PatternSyntax;
  ignoreCase: boolean;
  wholeWords: boolean;
}

const classes: Record<string, string> = {
  alpha: "\\p{L}",
  digit: "\\d",
  alnum: "\\p{L}\\p{N}",
  space: "\\s",
  upper: "\\p{Lu}",
  lower: "\\p{Ll}",
};

function expression({ pattern, syntax, ignoreCase }: Matching): RegExp | null {
  const source =
    syntax === "fixed"
      ? pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      : pattern.replace(/\[:(\w+):\]/g, (all, name: string) => classes[name] ?? all);
  const flags = ignoreCase ? "gi" : "g";
  // Patterns of git are not those of JavaScript: what cannot be read here is highlighted from the column.
  for (const extra of ["u", ""]) {
    try {
      return new RegExp(source, flags + extra);
    } catch {}
  }
  return null;
}

const wordCharacter = /[\p{L}\p{N}_]/u;
const isWord = (text: string, start: number, end: number) =>
  !wordCharacter.test(text[start - 1] ?? "") && !wordCharacter.test(text[end] ?? "");

/** Git counts the column in bytes, from 1. */
export function characterAt(text: string, column: number): number {
  const encoder = new TextEncoder();
  let bytes = 0;
  let index = 0;
  for (const character of text) {
    if (bytes >= column - 1) break;
    bytes += encoder.encode(character).length;
    index += character.length;
  }
  return index;
}

/** Where a matching line matches. Git only says where the first match starts. */
export function matchRanges(text: string, matching: Matching, column: number): Range[] {
  const ranges: Range[] = [];
  const regex = expression(matching);
  if (regex) {
    for (const match of text.matchAll(regex)) {
      const end = match.index + match[0].length;
      if (end === match.index) continue;
      if (!matching.wholeWords || isWord(text, match.index, end)) ranges.push([match.index, end]);
      if (ranges.length === 100) break;
    }
  }
  if (ranges.length > 0) return ranges;
  const start = characterAt(text, column);
  return start < text.length ? [[start, start + 1]] : [];
}

/** Cuts a long line so that its first match stays in sight. */
export function excerpt(text: string, ranges: readonly Range[], lead = 60, length = 400) {
  const first = ranges[0]?.[0] ?? 0;
  const from = first > lead * 2 ? first - lead : 0;
  const to = Math.min(text.length, from + length);
  return {
    text: text.slice(from, to),
    ranges: ranges
      .map(([start, end]): Range => [Math.max(0, start - from), Math.min(to - from, end - from)])
      .filter(([start, end]) => end > start),
    cutStart: from > 0,
    cutEnd: to < text.length,
  };
}
