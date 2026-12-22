import type { ConflictContent } from "@/bindings/ConflictContent";
import type { ConflictRegion } from "@/bindings/ConflictRegion";
import type { RegionChoice } from "@/bindings/RegionChoice";

/** The three-way content, once known to be text. */
export type TextContent = Extract<ConflictContent, { type: "text" }>;
export type Conflict = Extract<ConflictRegion, { type: "conflict" }>;
export type ChoiceType = RegionChoice["type"];
/** What a button can choose. "custom" is the result of typing. */
export type SimpleChoice = Exclude<ChoiceType, "custom" | "unresolved">;

/** Editors work with "\n" only; the backend puts the original line endings back. */
export const toLf = (text: string) => text.replaceAll("\r\n", "\n");

/**
 * A file cut at its conflicts: `texts[i]` comes before `conflicts[i]`, and the last text ends the file, so
 * there is always one more text than conflicts. Line endings are "\n".
 */
export interface Pieces {
  texts: string[];
  conflicts: Conflict[];
}

export function toPieces(regions: readonly ConflictRegion[]): Pieces {
  const texts = [""];
  const conflicts: Conflict[] = [];
  for (const region of regions) {
    if (region.type === "text") texts[texts.length - 1] += toLf(region.text);
    else {
      conflicts.push({
        ...region,
        ours: toLf(region.ours),
        base: region.base === null ? null : toLf(region.base),
        theirs: toLf(region.theirs),
      });
      texts.push("");
    }
  }
  return { texts, conflicts };
}

/** Puts `next` after `text`, on its own line. The same rule as `push_block` in git-core. */
export function pushBlock(text: string, next: string): string {
  if (next === "") return text;
  return text !== "" && !text.endsWith("\n") ? `${text}\n${next}` : text + next;
}

/** The lines a choice puts in the file. Null while nothing is chosen. */
export function choiceText(conflict: Conflict, choice: RegionChoice): string | null {
  switch (choice.type) {
    case "unresolved":
      return null;
    case "ours":
      return conflict.ours;
    case "theirs":
      return conflict.theirs;
    case "base":
      return conflict.base ?? "";
    case "oursThenTheirs":
      return pushBlock(conflict.ours, conflict.theirs);
    case "theirsThenOurs":
      return pushBlock(conflict.theirs, conflict.ours);
    case "neither":
      return "";
    case "custom":
      return choice.text;
  }
}

/** What `conflict_resolve_regions` would write, or null while a conflict remains. */
export function compose({ texts, conflicts }: Pieces, choices: readonly RegionChoice[]): string | null {
  let out = texts[0] ?? "";
  for (const [i, conflict] of conflicts.entries()) {
    const text = choiceText(conflict, choices[i] ?? { type: "unresolved" });
    if (text === null) return null;
    out = pushBlock(pushBlock(out, text), texts[i + 1] ?? "");
  }
  return out;
}

const markerOf = (line: string) => /^(<+|=+|>+|\|+)(?: |$)/.exec(line)?.[1] ?? "";

/** The lines of each conflict as they are in the file, markers included, to save it half resolved. */
export function rawConflicts(content: TextContent): string[] {
  const { texts, conflicts } = toPieces(content.regions);
  const file = toLf(content.worktree ?? "");
  const found: string[] = [];
  let at = 0;
  for (const [i, text] of texts.entries()) {
    if (!file.startsWith(text, at)) return conflicts.map(writeMarkers);
    at += text.length;
    if (i === conflicts.length) break;
    const end = endOfConflict(file, at);
    if (end === null) return conflicts.map(writeMarkers);
    found.push(file.slice(at, end));
    at = end;
  }
  return found;
}

function endOfConflict(file: string, start: number): number | null {
  let at = start;
  let size = 0;
  let separated = false;
  while (at < file.length) {
    const next = file.indexOf("\n", at) + 1 || file.length;
    const marker = markerOf(file.slice(at, next).replace(/\r?\n$/, ""));
    if (at === start) {
      if (!marker.startsWith("<")) return null;
      size = marker.length;
    } else if (marker.length === size) {
      if (marker.startsWith("=")) separated = true;
      else if (marker.startsWith(">") && separated) return next;
    }
    at = next;
  }
  return null;
}

/** For a file that git left without markers, because its attributes say not to merge it. */
function writeMarkers(conflict: Conflict): string {
  const line = (marker: string, label = "") => `${marker.repeat(7)}${label && ` ${label}`}\n`;
  return [
    line("<", conflict.oursLabel),
    conflict.ours,
    ...(conflict.base === null ? [] : [line("|"), conflict.base]),
    line("="),
    conflict.theirs,
    line(">", conflict.theirsLabel),
  ].reduce(pushBlock, "");
}

/**
 * Line numbers, from 1, that look like conflict markers. "=======" alone is not reported: it often
 * underlines a title.
 */
export function findMarkers(text: string): number[] {
  return text.split("\n").flatMap((line, i) => (/^(<{7}|>{7}|\|{7})(?: |\r?$)/.test(line) ? [i + 1] : []));
}

/** The first character that a file kept in its own encoding cannot contain. */
export function unsupportedCharacter(text: string, encoding: TextContent["encoding"]): string | null {
  if (text.includes("\0")) return "NUL";
  if (encoding === "utf8") return null;
  return /[\u{100}-\u{10ffff}]/u.exec(text)?.[0] ?? null;
}

/** Whether both sides have a text to merge. Otherwise one of them deleted the file, or never had it. */
export function isThreeWay(content: ConflictContent): content is TextContent {
  return content.type === "text" && content.ours !== null && content.theirs !== null;
}

/** What each side did to the lines, to explain a conflict in one sentence. */
export type ConflictStory = "bothAdded" | "bothChanged" | "oursRemoved" | "theirsRemoved" | "unknown";

export function storyOf({ ours, base, theirs }: Conflict): ConflictStory {
  if (base === null) return "unknown";
  if (base === "") return "bothAdded";
  if (ours === "") return "oursRemoved";
  if (theirs === "") return "theirsRemoved";
  return "bothChanged";
}
