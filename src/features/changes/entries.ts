import type { ChangeKind } from "@/bindings/ChangeKind";
import type { FileChange } from "@/bindings/FileChange";
import type { FileStatus } from "@/bindings/FileStatus";
import type { IndexFlags } from "@/bindings/IndexFlags";
import type { RepoPath } from "@/bindings/RepoPath";
import type { SubmoduleChange } from "@/bindings/SubmoduleChange";
import type { TreeNode } from "@/components";
import type { MoveKind } from "@/ipc/stage";

/** In the order of the screen. */
export const areas = ["conflicted", "staged", "unstaged", "untracked", "hidden", "ignored"] as const;
export type Area = (typeof areas)[number];

export type RowKind = ChangeKind | "untracked" | "conflicted" | "hidden" | "ignored";

/** One row. A file changed in both the index and the working tree has two. */
export interface ChangeRow {
  /** `<area>:<path>` */
  key: string;
  area: Area;
  path: RepoPath;
  originalPath: RepoPath | null;
  kind: RowKind;
  /** The file is also in the other of "staged" and "unstaged". */
  isPartial: boolean;
  submodule: SubmoduleChange | null;
  flags: IndexFlags | null;
}

/** Lines and modes, by area and path. */
export type Details = Record<"staged" | "unstaged", ReadonlyMap<RepoPath, FileChange>>;

export const rowKey = (area: Area, path: RepoPath) => `${area}:${path}`;

export function parseKey(key: string): { area: Area; path: RepoPath } {
  const colon = key.indexOf(":");
  return { area: key.slice(0, colon) as Area, path: key.slice(colon + 1) };
}

const byPath = (a: ChangeRow, b: ChangeRow) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

export function toRows(files: readonly FileStatus[], flagged: readonly IndexFlags[] = []): ChangeRow[] {
  const groups: Record<Area, ChangeRow[]> = {
    conflicted: [],
    staged: [],
    unstaged: [],
    untracked: [],
    hidden: [],
    ignored: [],
  };
  const add = (area: Area, kind: RowKind, file: FileStatus, isPartial = false) =>
    groups[area].push({
      key: rowKey(area, file.path),
      area,
      path: file.path,
      // A copy leaves its source alone, a rename made by both sides belongs to the staged one.
      originalPath: kind === "renamed" || kind === "copied" ? file.originalPath : null,
      kind,
      isPartial,
      submodule: file.submodule,
      flags: null,
    });
  for (const file of files) {
    if (file.kind === "conflicted") add("conflicted", "conflicted", file);
    else if (file.kind === "untracked") add("untracked", "untracked", file);
    else if (file.kind === "ignored") add("ignored", "ignored", file);
    else {
      const isPartial = file.staged !== null && file.unstaged !== null;
      if (file.staged) add("staged", file.staged, file, isPartial);
      if (file.unstaged) add("unstaged", file.unstaged, file, isPartial);
    }
  }
  for (const flags of flagged) {
    groups.hidden.push({
      key: rowKey("hidden", flags.path),
      area: "hidden",
      path: flags.path,
      originalPath: null,
      kind: "hidden",
      isPartial: false,
      submodule: null,
      flags,
    });
  }
  return areas.flatMap((area) => groups[area].sort(byPath));
}

export function filterRows(rows: readonly ChangeRow[], filter: string): readonly ChangeRow[] {
  const words = filter.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return rows;
  return rows.filter((row) => {
    const text = `${row.path}\n${row.originalPath ?? ""}`.toLocaleLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/* --------------------------------------------------------------------- tree */

export type ChangeNode =
  | { type: "area"; area: Area; count: number }
  /** `path` ends with "/". `label` is what is below the folder above. */
  | { type: "folder"; area: Area; path: string; label: string; count: number }
  | { type: "file"; row: ChangeRow };

type Node = TreeNode<ChangeNode>;

/** Folders are open unless closed, so what is remembered is the closed ones. */
export const folderKey = (area: Area, path: string) => `folder:${area}:${path}`;

interface Folder {
  path: string;
  folders: Map<string, Folder>;
  rows: ChangeRow[];
}

function folderNodes(area: Area, folder: Folder): Node[] {
  const nodes: Node[] = [];
  const names = [...folder.folders.keys()].sort();
  for (const name of names) {
    let child = folder.folders.get(name) as Folder;
    // A folder that only holds a folder is written on one line.
    while (child.rows.length === 0 && child.folders.size === 1)
      child = [...child.folders.values()][0] as Folder;
    const children = folderNodes(area, child);
    const count = children.reduce((sum, { data }) => sum + (data.type === "folder" ? data.count : 1), 0);
    const label = child.path.slice(folder.path.length, -1);
    nodes.push({
      key: folderKey(area, child.path),
      data: { type: "folder", area, path: child.path, label, count },
      children,
    });
  }
  for (const row of folder.rows) nodes.push({ key: row.key, data: { type: "file", row } });
  return nodes;
}

function toFolders(area: Area, rows: readonly ChangeRow[]): Node[] {
  const root: Folder = { path: "", folders: new Map(), rows: [] };
  for (const row of rows) {
    let folder = root;
    let from = 0;
    // The last character is "/" for a whole new folder.
    for (let slash = row.path.indexOf("/"); slash !== -1 && slash < row.path.length - 1; ) {
      const name = row.path.slice(from, slash);
      let next = folder.folders.get(name);
      if (!next) {
        next = { path: row.path.slice(0, slash + 1), folders: new Map(), rows: [] };
        folder.folders.set(name, next);
      }
      folder = next;
      from = slash + 1;
      slash = row.path.indexOf("/", from);
    }
    folder.rows.push(row);
  }
  return folderNodes(area, root);
}

/** Groups the rows. `always` are the groups shown even when they are empty. */
export function toNodes(
  rows: readonly ChangeRow[],
  layout: "list" | "tree",
  always: readonly Area[] = [],
): Node[] {
  return areas.flatMap((area) => {
    const own = rows.filter((row) => row.area === area);
    if (own.length === 0 && !always.includes(area)) return [];
    const children: Node[] =
      layout === "tree"
        ? toFolders(area, own)
        : own.map((row) => ({ key: row.key, data: { type: "file", row } }));
    return [{ key: area, data: { type: "area", area, count: own.length }, children }];
  });
}

/** Keys of every folder, to open them all. */
export function folderKeys(nodes: readonly Node[]): string[] {
  return nodes.flatMap((node) => {
    if (!node.children) return [];
    return [...(node.data.type === "folder" ? [node.key] : []), ...folderKeys(node.children)];
  });
}

/** The files behind selected keys: a file, everything in a folder, or a whole group. */
export function rowsOfKeys(rows: readonly ChangeRow[], keys: readonly string[]): ChangeRow[] {
  if (keys.length === 0) return [];
  const exact = new Set(keys);
  const folders = keys.flatMap((key) =>
    key.startsWith("folder:") ? [parseKey(key.slice("folder:".length))] : [],
  );
  return rows.filter(
    (row) =>
      exact.has(row.key) ||
      exact.has(row.area) ||
      folders.some(({ area, path }) => row.area === area && row.path.startsWith(path)),
  );
}

/* -------------------------------------------------------------------- moves */

/** What moving files from a group to another means. Null when there is nothing to do. */
export function moveBetween(from: Area, to: Area): "stage" | "unstage" | null {
  const isInWorktree = (area: Area) => area === "unstaged" || area === "untracked";
  if (isInWorktree(from) && to === "staged") return "stage";
  if (from === "staged" && isInWorktree(to)) return "unstage";
  return null;
}

/** The usual move for a group, that of Space and of the buttons. */
export function mainMove(area: Area): "stage" | "unstage" | null {
  if (area === "staged") return "unstage";
  return area === "unstaged" || area === "untracked" ? "stage" : null;
}

/** Git needs both names to move a rename whole. */
export const pathsOf = (rows: readonly ChangeRow[]): RepoPath[] => [
  ...new Set(
    rows.flatMap((row) =>
      row.kind === "renamed" && row.originalPath !== null ? [row.path, row.originalPath] : [row.path],
    ),
  ),
];

/** How the move of these rows shows in the status. */
export const discardKind = (area: Area): MoveKind => (area === "staged" ? "discardStaged" : "discard");

/** The rows a move really concerns, whatever else is selected. */
export function movable(rows: readonly ChangeRow[], move: "stage" | "unstage" | "discard"): ChangeRow[] {
  if (move === "discard") {
    // Discarding what is staged also loses what is not: it is offered for one group at a time.
    const inWorktree = rows.filter((row) => row.area === "unstaged" || row.area === "untracked");
    return inWorktree.length > 0 ? inWorktree : rows.filter((row) => row.area === "staged");
  }
  return rows.filter((row) => mainMove(row.area) === move);
}

/**
 * Where to go once `leaving` are gone: the next file of the same group, or else the previous one, or else
 * the first of what remains.
 */
export function nextKey(rows: readonly ChangeRow[], leaving: ReadonlySet<string>): string | null {
  const last = rows.findLastIndex((row) => leaving.has(row.key));
  const area = rows[last]?.area;
  const stays = (row: ChangeRow | undefined) => row !== undefined && !leaving.has(row.key);
  for (let i = last + 1; rows[i]?.area === area && area; i++) if (stays(rows[i])) return rows[i]?.key ?? null;
  for (let i = last - 1; i >= 0 && rows[i]?.area === area; i--)
    if (stays(rows[i])) return rows[i]?.key ?? null;
  const toDo = (row: ChangeRow) => mainMove(row.area) === "stage" || row.area === "conflicted";
  return (rows.find((row) => stays(row) && toDo(row)) ?? null)?.key ?? null;
}

/**
 * The rows for the selection, after the list changed. A file that moved to another group, for example with
 * `git add` in a terminal, is followed there.
 */
export function followSelection(rows: readonly ChangeRow[], keys: readonly string[]): readonly string[] {
  const [only] = keys;
  if (only === undefined || keys.length > 1 || !only.includes(":") || only.startsWith("folder:")) return keys;
  if (rows.some((row) => row.key === only)) return keys;
  const { path } = parseKey(only);
  const elsewhere = rows.find((row) => row.path === path && row.area !== "hidden");
  return elsewhere ? [elsewhere.key] : keys;
}

/* ------------------------------------------------------------------ details */

export type Mark = "submodule" | "symlink" | "mode" | "nested" | "intent";

/** What deserves a word next to the name, beyond the kind of change. */
export function marksOf(row: ChangeRow, detail: FileChange | undefined): Mark[] {
  const marks: Mark[] = [];
  if (row.submodule || detail?.isSubmodule) marks.push("submodule");
  else if (row.path.endsWith("/")) marks.push("nested");
  if (detail?.oldMode === "120000" || detail?.newMode === "120000") marks.push("symlink");
  else if (detail?.oldMode && detail.newMode && detail.oldMode !== detail.newMode) marks.push("mode");
  if (row.area === "unstaged" && row.kind === "added") marks.push("intent");
  return marks;
}
