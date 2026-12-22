import type { Worktree } from "@/bindings/Worktree";
import type { WorktreeContent } from "@/bindings/WorktreeContent";
import { joinPath, splitPath } from "@/components";

export const nameOf = ({ path }: Pick<Worktree, "path">): string => splitPath(path).name;

/** The folder proposed for a new worktree: next to the main one, named after it and what it checks out. */
export function proposePath(main: string, name: string): string {
  const { folder, name: project } = splitPath(main);
  const suffix = name.replace(/[\s/\\:*?"<>|]+/g, "-").replace(/^-+|[-.]+$/g, "");
  return joinPath(folder, [project.replace(/\.git$/, ""), suffix].filter(Boolean).join("-"));
}

/** Git refuses to remove these without `force`. It says nothing of the ignored files. */
export const needsForce = (content: WorktreeContent): boolean =>
  content.changed.length > 0 || content.untracked.length > 0;
