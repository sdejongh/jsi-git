/** Sorting, filtering and grouping of branches. Pure, so it can be tested. */
import type { TreeNode } from "@/components";
import type { Branch } from "@/ipc/types";

export type Sort = "name" | "date" | "position";
export type Show = "all" | "merged" | "unmerged" | "gone" | "unpublished" | "behind";
export type Layout = "folders" | "flat";

export type BranchNode =
  | { type: "section"; remote: string | null; branches: Branch[] }
  | { type: "folder"; name: string; branches: Branch[] }
  | { type: "branch"; label: string; branch: Branch };

/** The branch others are measured against: the default one of a remote, or the usual names. */
export function mainBranch(branches: readonly Branch[]): Branch | undefined {
  const local = branches.filter((branch) => branch.remote === null);
  const main = branches.find((branch) => branch.isDefault);
  return (
    local.find((branch) => branch.name === main?.shortName) ??
    local.find((branch) => branch.name === "main" || branch.name === "master") ??
    main ??
    local.find((branch) => branch.current)
  );
}

export interface Filter {
  text: string;
  show: Show;
  /** Full names of the branches whose commits are all in the main one. */
  merged: ReadonlySet<string>;
}

export function matches(branch: Branch, { text, show, merged }: Filter): boolean {
  const words = text.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const haystack = [branch.name, branch.tip.authorName, branch.tip.subject].join("\n").toLocaleLowerCase();
  if (!words.every((word) => haystack.includes(word))) return false;
  const isLocal = branch.remote === null;
  switch (show) {
    case "all":
      return true;
    case "merged":
      return merged.has(branch.fullName);
    case "unmerged":
      return !merged.has(branch.fullName);
    case "gone":
      return branch.upstreamGone;
    case "unpublished":
      return isLocal && branch.upstream === null;
    case "behind":
      return branch.behind > 0;
  }
}

const byName = (a: Branch, b: Branch) => a.shortName.localeCompare(b.shortName, undefined, { numeric: true });

export function sortBranches(branches: readonly Branch[], sort: Sort): Branch[] {
  const compare: Record<Sort, (a: Branch, b: Branch) => number> = {
    name: byName,
    date: (a, b) => b.tip.time - a.tip.time || byName(a, b),
    position: (a, b) => b.ahead + b.behind - (a.ahead + a.behind) || byName(a, b),
  };
  return [...branches].sort(compare[sort]);
}

/**
 * Folders and branches at the same level keep the order of the list: a folder comes with its first branch.
 * A folder with a single branch would only take a row more: the branch shows its whole path instead.
 */
function folders(branches: readonly Branch[], prefix: string, scope: string): TreeNode<BranchNode>[] {
  const groups = new Map<string, Branch[]>();
  for (const branch of branches) {
    const rest = branch.shortName.slice(prefix.length);
    const slash = rest.indexOf("/");
    const key = slash === -1 ? rest : rest.slice(0, slash + 1);
    groups.set(key, [...(groups.get(key) ?? []), branch]);
  }
  return [...groups].map(([key, members]) => {
    const [first] = members as [Branch];
    if (members.length === 1) {
      const label = first.shortName.slice(prefix.length);
      return { key: first.fullName, data: { type: "branch", label, branch: first } };
    }
    return {
      key: `folder:${scope}${prefix}${key}`,
      data: { type: "folder", name: key.slice(0, -1), branches: members },
      children: folders(members, `${prefix}${key}`, scope),
    };
  });
}

/** Local branches, then those of each remote. */
export function toTree(branches: readonly Branch[], layout: Layout): TreeNode<BranchNode>[] {
  const remotes = [...new Set(branches.map((branch) => branch.remote))].sort((a, b) =>
    a === null ? -1 : b === null ? 1 : a.localeCompare(b),
  );
  return remotes.map((remote) => {
    const own = branches.filter((branch) => branch.remote === remote);
    const scope = `${remote ?? ""}:`;
    return {
      key: `section:${remote ?? ""}`,
      data: { type: "section", remote, branches: own },
      children:
        layout === "folders"
          ? folders(own, "", scope)
          : own.map((branch) => ({
              key: branch.fullName,
              data: { type: "branch", label: branch.shortName, branch },
            })),
    };
  });
}

/** The keys of everything that opens and closes. */
export const openableKeys = (nodes: readonly TreeNode<BranchNode>[]): string[] =>
  nodes.flatMap((node) => (node.children ? [node.key, ...openableKeys(node.children)] : []));

export const branchesOf = ({ data }: TreeNode<BranchNode>): Branch[] =>
  data.type === "branch" ? [data.branch] : data.branches;

export const unique = (branches: readonly Branch[]): Branch[] => [
  ...new Map(branches.map((branch) => [branch.fullName, branch])).values(),
];

/** Why a branch cannot be deleted here, or null when it can. */
export const keptBecause = (branch: Branch): "current" | "worktree" | null =>
  branch.current ? "current" : branch.worktree !== null ? "worktree" : null;

/** A local branch that only has to move forward to be up to date with its upstream. */
export const canFastForward = (branch: Branch): boolean =>
  branch.remote === null &&
  !branch.current &&
  branch.worktree === null &&
  branch.upstream !== null &&
  !branch.upstreamGone &&
  branch.ahead === 0 &&
  branch.behind > 0;

export type NameProblem = "invalid" | "taken" | "folder" | "parent";

/** The rules of `git check-ref-format`, and what a file system cannot hold: `a` next to `a/b`. */
export function nameProblem(name: string, taken: readonly string[]): NameProblem | null {
  const isInvalid =
    // biome-ignore lint/suspicious/noControlCharactersInRegex: git refuses them
    /[\u0000-\u0020\u007f~^:?*[\\]|\.\.|@\{|\/\/|\/$|^\/|\.$|^-/.test(name) ||
    name === "@" ||
    name === "HEAD" ||
    name.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock"));
  if (isInvalid) return "invalid";
  if (taken.includes(name)) return "taken";
  if (taken.some((other) => other.startsWith(`${name}/`))) return "folder";
  if (taken.some((other) => name.startsWith(`${other}/`))) return "parent";
  return null;
}

/** What people type for a branch often has spaces. */
export const suggestName = (text: string): string => text.replace(/\s+/g, "-");
