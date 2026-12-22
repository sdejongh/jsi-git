import type { Submodule } from "@/bindings/Submodule";
import type { Subtree } from "@/bindings/Subtree";
import type { TreeNode } from "@/components";
import type { Tone } from "@/components/Badge";

export type ModuleNode =
  | { type: "section"; id: "submodules" | "subtrees"; count: number }
  | { type: "submodule"; submodule: Submodule; label: string }
  | { type: "subtree"; subtree: Subtree };

export const isAbsent = ({ state }: Submodule): boolean =>
  state === "notInitialized" || state === "notCheckedOut";
export const hasChanges = ({ hasModifiedFiles, hasUntrackedFiles }: Submodule): boolean =>
  hasModifiedFiles || hasUntrackedFiles;

export interface Remark {
  key: "conflicted" | "absent" | "behind" | "ahead" | "diverged" | "other" | "changed" | "incoming";
  tone: Tone;
  count?: number;
}

/** What there is to say of a submodule, the most urgent first. Nothing when all is well. */
export function remarksOf(submodule: Submodule): Remark[] {
  const { state, ahead, behind, incoming } = submodule;
  if (state === "conflicted") return [{ key: "conflicted", tone: "conflict" }];
  if (isAbsent(submodule)) return [{ key: "absent", tone: "neutral" }];
  const remarks: Remark[] = [];
  if (state === "differentCommit") {
    if (behind && ahead) remarks.push({ key: "diverged", tone: "modified" });
    else if (behind) remarks.push({ key: "behind", tone: "modified", count: behind });
    else if (ahead) remarks.push({ key: "ahead", tone: "added", count: ahead });
    // The recorded commit was not fetched.
    else remarks.push({ key: "other", tone: "modified" });
  }
  if (hasChanges(submodule)) remarks.push({ key: "changed", tone: "modified" });
  if (incoming) remarks.push({ key: "incoming", tone: "accent", count: incoming });
  return remarks;
}

/** The submodule that contains another one, which is the only place to change it from. */
export const parentOf = (all: readonly Submodule[], { path, depth }: Submodule): Submodule | undefined =>
  all.find((other) => other.depth === depth - 1 && path.startsWith(`${other.path}/`));

export const sectionKey = (id: string) => `section:${id}`;
export const subtreeKey = (prefix: string) => `subtree:${prefix}`;
export const submoduleKey = (path: string) => `submodule:${path}`;

/** One section for each kind, with the submodules of a submodule under it. */
export function toNodes(
  submodules: readonly Submodule[],
  subtrees: readonly Subtree[],
): TreeNode<ModuleNode>[] {
  const under = (parent: Submodule | undefined): TreeNode<ModuleNode>[] =>
    submodules
      .filter((item) => (parent ? parentOf(submodules, item) === parent : item.depth === 0))
      .map((submodule) => {
        const children = under(submodule);
        const label = parent ? submodule.path.slice(parent.path.length + 1) : submodule.path;
        return {
          key: submoduleKey(submodule.path),
          data: { type: "submodule", submodule, label },
          ...(children.length > 0 && { children }),
        };
      });
  const section = (id: "submodules" | "subtrees", children: TreeNode<ModuleNode>[]) =>
    children.length === 0
      ? []
      : [{ key: sectionKey(id), data: { type: "section" as const, id, count: children.length }, children }];
  return [
    ...section("submodules", under(undefined)),
    ...section(
      "subtrees",
      subtrees.map((subtree) => ({ key: subtreeKey(subtree.prefix), data: { type: "subtree", subtree } })),
    ),
  ];
}
