import type { Blame } from "@/bindings/Blame";
import type { BlameCommit } from "@/bindings/BlameCommit";
import type { BlameHunk } from "@/bindings/BlameHunk";
import type { BlameLine } from "@/bindings/BlameLine";
import type { RepoPath } from "@/bindings/RepoPath";

export interface BlameModel {
  text: string[];
  lines: BlameLine[];
  hunks: BlameHunk[];
  commits: BlameCommit[];
  /** The hunk of each line. */
  hunkOf: Int32Array;
  /** The age of each commit, from 0 (oldest) to `AGES - 1`. */
  ages: number[];
}

export const AGES = 5;

/**
 * Ages are ranks among the commits of the file, not spans of time: one old commit among recent ones would
 * otherwise flatten the whole scale. Lines not committed yet are the newest.
 */
export function ageBuckets(commits: readonly BlameCommit[]): number[] {
  const times = [...new Set(commits.filter((it) => !it.isUncommitted).map((it) => it.author.time))].sort(
    (a, b) => a - b,
  );
  const rank = new Map(times.map((time, i) => [time, i]));
  return commits.map((commit) => {
    if (commit.isUncommitted || times.length < 2) return AGES - 1;
    return Math.round(((rank.get(commit.author.time) ?? 0) / (times.length - 1)) * (AGES - 1));
  });
}

export function blameModel(blame: Blame): BlameModel {
  const count = blame.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
  const lines: BlameLine[] = new Array(count);
  const hunkOf = new Int32Array(count);
  let at = 0;
  blame.hunks.forEach((hunk, index) => {
    for (const line of hunk.lines) {
      lines[at] = line;
      hunkOf[at] = index;
      at++;
    }
  });
  return {
    text: lines.map((line) => line.text),
    lines,
    hunks: blame.hunks,
    commits: blame.commits,
    hunkOf,
    ages: ageBuckets(blame.commits),
  };
}

export function originOf(model: BlameModel, index: number) {
  const hunk = model.hunks[model.hunkOf[index] ?? -1];
  const line = model.lines[index];
  const commit = hunk && model.commits[hunk.commit];
  return hunk && line && commit ? { hunk, line, commit } : null;
}

export const startsHunk = (model: BlameModel, index: number) =>
  index === 0 || model.hunkOf[index] !== model.hunkOf[index - 1];

/** A file at a version, with the line to look at. Null revision is the working tree. */
export interface Step {
  path: RepoPath;
  revision: string | null;
  /** From 1. */
  line: number;
}

/**
 * Where to look to see a line before the commit that last changed it: the same file in the parent, under its
 * former name if it was renamed. The line number is the one it had in that commit, which is close to where it
 * comes from. Null when the line appeared with that commit.
 */
export function before(model: BlameModel, index: number): Step | null {
  const origin = originOf(model, index);
  const previous = origin?.hunk.previous;
  if (!origin || !previous) return null;
  return { path: previous.path, revision: previous.oid, line: origin.line.originalNumber };
}
