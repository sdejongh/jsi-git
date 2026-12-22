/** Cuts a line of code into pieces that each have one style. */
import type { TextRange } from "@/bindings/TextRange";

/** A piece of code of one colour. */
export interface Token {
  start: number;
  end: number;
  className: string;
}

export interface Segment {
  start: number;
  text: string;
  className: string | undefined;
  /** Among the words that changed. */
  changed: boolean;
  kind: "text" | "space" | "tab" | "invisible";
}

/**
 * Characters that are invisible or reorder the text around them. They are always shown: source code can hide
 * a change behind them. The two joiners are left out, because some writing systems and emoji need them.
 */
const invisible = String.raw`(?![\t\u200c\u200d])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]`;
const invisibleOnly = new RegExp(invisible, "u");
const special = new RegExp(`(?<invisible>${invisible})|(?<tab>\\t)|(?<space> +)`, "gu");

export interface SegmentOptions {
  tokens?: readonly Token[] | undefined;
  changed?: readonly TextRange[];
  showWhitespace?: boolean;
  /** A position where a segment must start. */
  splitAt?: number;
}

export function toSegments(
  text: string,
  { tokens = [], changed = [], showWhitespace = false, splitAt = 0 }: SegmentOptions,
): Segment[] {
  const cuts = new Set([0, splitAt, text.length]);
  for (const { start, end } of tokens) cuts.add(Math.min(start, text.length)).add(Math.min(end, text.length));
  for (const { start, end } of changed)
    cuts.add(Math.min(start, text.length)).add(Math.min(end, text.length));
  const sorted = [...cuts].sort((a, b) => a - b);

  const segments: Segment[] = [];
  let token = 0;
  let word = 0;
  for (let i = 0; i + 1 < sorted.length; i++) {
    const start = sorted[i] as number;
    const end = sorted[i + 1] as number;
    while ((tokens[token]?.end ?? Number.POSITIVE_INFINITY) <= start) token++;
    while ((changed[word]?.end ?? Number.POSITIVE_INFINITY) <= start) word++;
    const style = {
      className: (tokens[token]?.start ?? text.length) <= start ? tokens[token]?.className : undefined,
      changed: (changed[word]?.start ?? text.length) <= start,
    };
    const piece = text.slice(start, end);
    if (!showWhitespace && !invisibleOnly.test(piece)) {
      segments.push({ start, text: piece, kind: "text", ...style });
      continue;
    }
    let done = 0;
    for (const match of piece.matchAll(special)) {
      const kind = match.groups?.invisible ? "invisible" : match.groups?.tab ? "tab" : "space";
      if (kind !== "invisible" && !showWhitespace) continue;
      if (match.index > done) {
        segments.push({ start: start + done, text: piece.slice(done, match.index), kind: "text", ...style });
      }
      segments.push({ start: start + match.index, text: match[0], kind, ...style });
      done = match.index + match[0].length;
    }
    if (done < piece.length) {
      segments.push({ start: start + done, text: piece.slice(done), kind: "text", ...style });
    }
  }
  return segments;
}

/** The name of an invisible character, such as "U+202E". */
export function codePoint(character: string): string {
  return `U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;
}
