import type { FileStatus } from "@/bindings/FileStatus";
import type { RepoPath } from "@/bindings/RepoPath";
import type { TreeEntry } from "@/bindings/TreeEntry";

/*
 * Paths are whatever git-core gives, invalid bytes included. "/" is the only character looked at: it never
 * belongs to an escape.
 */
export const parentOf = (path: RepoPath): RepoPath | null => {
  const slash = path.lastIndexOf("/");
  return slash > 0 ? path.slice(0, slash) : null;
};

export const nameOf = (path: RepoPath): string => path.slice(path.lastIndexOf("/") + 1);

/** The folders above a path, outermost first. */
export function ancestorsOf(path: RepoPath): RepoPath[] {
  const parts = path.split("/");
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

/** What happened to a file of the working tree since the last commit. */
export type Mark = "added" | "modified" | "renamed" | "untracked" | "conflicted";

export interface Entry extends TreeEntry {
  mark?: Mark;
  /** The path in the last commit of a renamed file. */
  originalPath?: RepoPath | null;
}

const markOf = (file: FileStatus): Mark =>
  file.kind === "untracked"
    ? "untracked"
    : file.kind === "conflicted"
      ? "conflicted"
      : file.staged === "added" || file.unstaged === "added"
        ? "added"
        : file.originalPath !== null
          ? "renamed"
          : "modified";

const isGone = (file: FileStatus) =>
  file.unstaged === "deleted" || (file.staged === "deleted" && file.unstaged === null);

const rank = (entry: TreeEntry) => (entry.kind === "directory" || entry.kind === "submodule" ? 0 : 1);
export const byKindThenPath = (a: TreeEntry, b: TreeEntry) =>
  rank(a) - rank(b) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/**
 * One folder of the working tree: the folder of the last commit, without what was deleted or moved away,
 * with what is new.
 */
export function worktreeEntries(
  committed: readonly TreeEntry[],
  status: readonly FileStatus[],
  directory: RepoPath | null,
): Entry[] {
  const prefix = directory === null ? "" : `${directory}/`;
  const entries = new Map<RepoPath, Entry>(committed.map((entry) => [entry.path, entry]));
  // A file can have two records: deleted from the index and still there, untracked.
  const present = new Set(status.filter((file) => !isGone(file)).map((file) => file.path));
  const gone = new Set<RepoPath>();
  for (const file of status) {
    if (file.kind === "ignored") continue;
    if (isGone(file) && !present.has(file.path)) gone.add(file.path);
    if (file.originalPath !== null && file.staged === "renamed") gone.add(file.originalPath);
  }
  for (const path of gone) entries.delete(path);

  for (const file of status) {
    if (file.kind === "ignored" || !file.path.startsWith(prefix)) continue;
    const rest = file.path.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash !== -1) {
      // A folder with changes, or a whole untracked folder when its path ends with "/".
      const path = prefix + rest.slice(0, slash);
      const folder = entries.get(path);
      const mark = slash === rest.length - 1 ? markOf(file) : "modified";
      if (folder) entries.set(path, { ...folder, mark: folder.mark ?? mark });
      // A folder that only held deleted files is not made again.
      else if (!gone.has(file.path)) {
        const made = { name: rest.slice(0, slash), path, kind: "directory" as const, mode: "040000" };
        entries.set(path, { ...made, oid: "", size: null, mark });
      }
      continue;
    }
    if (gone.has(file.path)) continue;
    const own = entries.get(file.path);
    const made = { name: rest, path: file.path, mode: "100644", oid: "", size: null };
    entries.set(file.path, {
      ...(own ?? made),
      kind: file.submodule ? "submodule" : (own?.kind ?? "file"),
      mark: markOf(file),
      originalPath: file.originalPath,
    });
  }
  return [...entries.values()].sort(byKindThenPath);
}

/** The loaded entries whose name holds the text, wherever they are. */
export function filterEntries(folders: ReadonlyMap<RepoPath | "", readonly Entry[]>, text: string): Entry[] {
  const needle = text.toLocaleLowerCase();
  return [...folders.values()]
    .flat()
    .filter((entry) => entry.name.toLocaleLowerCase().includes(needle))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}
