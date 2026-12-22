/** What a stash is called and holds. Pure, so it can be tested. */
import type { FileChange } from "@/bindings/FileChange";
import type { StashDetail } from "@/bindings/StashDetail";
import type { StashEntry } from "@/ipc/types";

export interface StashTitle {
  text: string;
  /** Git made the title from the current commit, because nobody gave one. */
  isAutomatic: boolean;
}

/** `On main: my message` without what the list shows elsewhere. */
export function titleOf({ message }: Pick<StashEntry, "message">): StashTitle {
  const [, kind, rest] = /^(WIP on|On) (?:\(no branch\)|[^:]+): ([\s\S]*)$/.exec(message) ?? [];
  if (kind === undefined || rest === undefined) return { text: message, isAutomatic: false };
  const isAutomatic = kind === "WIP on";
  return { text: isAutomatic ? rest.replace(/^[0-9a-f]{7,64} /, "") : rest, isAutomatic };
}

export type Part = "tracked" | "staged" | "untracked";
export interface StashedFile {
  file: FileChange;
  part: Part;
  /** The commit that has the file. */
  source: string;
  from: string | null;
}

/** All the files of a stash, once each. */
export function filesOf({ entry, indexCommit, untrackedCommit, files, staged, untracked }: StashDetail) {
  const wasStaged = new Set(staged.map((file) => file.path));
  const inWorktree = new Set(files.map((file) => file.path));
  const tracked = files.map(
    (file): StashedFile => ({
      file,
      part: wasStaged.has(file.path) ? "staged" : "tracked",
      source: entry.oid,
      from: entry.base,
    }),
  );
  // Staged, then put back in the worktree: only the index had it.
  const onlyStaged = staged
    .filter((file) => !inWorktree.has(file.path))
    .map((file): StashedFile => ({ file, part: "staged", source: indexCommit, from: entry.base }));
  const added = untracked.map(
    (file): StashedFile => ({ file, part: "untracked", source: untrackedCommit ?? entry.oid, from: null }),
  );
  return [...tracked, ...onlyStaged, ...added];
}

/** Which revision to read the chosen files from. A deleted file has nothing to read: it is left out. */
export function sourcesOf(files: readonly StashedFile[], chosen: ReadonlySet<string>): Map<string, string[]> {
  const sources = new Map<string, string[]>();
  for (const { file, source } of files) {
    if (!chosen.has(file.path) || file.change === "deleted") continue;
    sources.set(source, [...(sources.get(source) ?? []), file.path]);
  }
  return sources;
}
