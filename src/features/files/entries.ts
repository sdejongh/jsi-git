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

const rank = (entry: TreeEntry) => (entry.kind === "directory" || entry.kind === "submodule" ? 0 : 1);
export const byKindThenPath = (a: TreeEntry, b: TreeEntry) =>
  rank(a) - rank(b) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/**
 * What the status says of the entries of one folder of the working tree. A folder is marked when something
 * changed inside; a whole new folder comes as a path ending with "/".
 */
export function markEntries(
  entries: readonly TreeEntry[],
  status: readonly FileStatus[],
  directory: RepoPath | null,
): Entry[] {
  const prefix = directory === null ? "" : `${directory}/`;
  const marks = new Map<RepoPath, { mark: Mark; originalPath?: RepoPath | null }>();
  // Inside a new folder, everything is new.
  const inNewFolder = status.some((file) => file.path.endsWith("/") && prefix.startsWith(file.path));
  for (const file of status) {
    if (file.kind === "ignored" || !file.path.startsWith(prefix)) continue;
    const rest = file.path.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash === -1) marks.set(file.path, { mark: markOf(file), originalPath: file.originalPath });
    else {
      const folder = prefix + rest.slice(0, slash);
      const mark = slash === rest.length - 1 ? markOf(file) : "modified";
      if (!marks.has(folder) || mark !== "modified") marks.set(folder, { mark });
    }
  }
  return entries.map((entry) => ({
    ...entry,
    ...(inNewFolder ? { mark: "untracked" as const } : marks.get(entry.path)),
  }));
}

/** A file known by its path alone, as the list of all files gives it. */
export const fileEntry = (path: RepoPath): Entry => ({
  name: nameOf(path),
  path,
  kind: "file",
  mode: "100644",
  oid: "",
  size: null,
});

/** The paths holding the text, those whose name holds it first. */
export function matchingPaths(paths: readonly RepoPath[], text: string, limit = 1000): RepoPath[] {
  const needle = text.toLocaleLowerCase();
  const inName: RepoPath[] = [];
  const elsewhere: RepoPath[] = [];
  for (const path of paths) {
    if (nameOf(path).toLocaleLowerCase().includes(needle)) inName.push(path);
    else if (path.toLocaleLowerCase().includes(needle)) elsewhere.push(path);
    if (inName.length >= limit) break;
  }
  return [...inName, ...elsewhere].slice(0, limit);
}
