import type { SparseFolder } from "@/bindings/SparseFolder";
import type { SparseState } from "@/bindings/SparseState";
import type { TreeNode } from "@/components";

export type Choice = "all" | "some" | "none";

const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** The folders as a tree. "" holds those of the root. */
export function childrenByFolder(folders: readonly SparseFolder[]): Map<string, SparseFolder[]> {
  const children = new Map<string, SparseFolder[]>();
  for (const folder of folders) {
    const parent = parentOf(folder.path);
    const list = children.get(parent);
    if (list) list.push(folder);
    else children.set(parent, [folder]);
  }
  return children;
}

export function toNodes(
  children: ReadonlyMap<string, SparseFolder[]>,
  parent = "",
): TreeNode<SparseFolder>[] {
  return (children.get(parent) ?? []).map((folder) => ({
    key: folder.path,
    data: folder,
    ...(children.has(folder.path) && { children: toNodes(children, folder.path) }),
  }));
}

/** The chosen folder that contains this one, or itself. */
function coveredBy(chosen: ReadonlySet<string>, path: string): string | null {
  for (let at = path; at !== ""; at = parentOf(at)) if (chosen.has(at)) return at;
  return null;
}

/** Folders that are not chosen but contain one that is: git keeps their own files too. */
export function parentsOf(chosen: ReadonlySet<string>): Set<string> {
  const parents = new Set<string>();
  for (const path of chosen) {
    for (let at = parentOf(path); at !== "" && !parents.has(at); at = parentOf(at)) parents.add(at);
  }
  return parents;
}

export function choiceOf(chosen: ReadonlySet<string>, parents: ReadonlySet<string>, path: string): Choice {
  if (coveredBy(chosen, path) !== null) return "all";
  return parents.has(path) ? "some" : "none";
}

/**
 * Adds a folder, or takes it out. Taking one out of a chosen folder leaves the other folders next to it, and
 * next to each of its parents.
 */
export function toggle(
  chosen: ReadonlySet<string>,
  path: string,
  children: ReadonlyMap<string, SparseFolder[]>,
): Set<string> {
  const next = new Set(chosen);
  const cover = coveredBy(chosen, path);
  if (cover === null) {
    for (const other of chosen) if (other.startsWith(`${path}/`)) next.delete(other);
    return next.add(path);
  }
  next.delete(cover);
  for (let at = path; at !== cover; at = parentOf(at)) {
    for (const sibling of children.get(parentOf(at)) ?? []) if (sibling.path !== at) next.add(sibling.path);
  }
  return next;
}

/** What is chosen now. Without a sparse checkout, that is every folder. */
export function currentChoice(state: SparseState, folders: readonly SparseFolder[]): Set<string> {
  if (state.enabled && state.cone) return new Set(state.patterns);
  return new Set(folders.filter(({ path }) => !path.includes("/")).map(({ path }) => path));
}

export const isSame = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean =>
  a.size === b.size && [...a].every((item) => b.has(item));

/** The lines of a text, without the empty ones. */
export const readPatterns = (typed: string): string[] =>
  typed.split(/\r?\n/).filter((line) => line.trim() !== "");
