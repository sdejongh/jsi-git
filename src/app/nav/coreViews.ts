import {
  Archive,
  Bug,
  CircleDot,
  CloudDownload,
  FilePen,
  FileStack,
  FolderTree,
  GitBranch,
  GitGraph,
  GitPullRequest,
  History,
  Layers,
  PackageOpen,
  SquareTerminal,
  Tag,
  Wrench,
} from "lucide-react";
import type { IconType } from "@/components/types";

/**
 * Views the product is expected to have, so that each keeps its place, icon and shortcut whichever feature
 * provides it. A feature takes one over by declaring a view with the same id. Texts are in the "nav"
 * namespace. Until then the view shows a placeholder in the browser preview and is hidden in the real app.
 */
export interface CoreView {
  id: string;
  icon: IconType;
  nav: "main" | "tools";
  order: number;
  shortcut?: string;
}

export const coreViews: readonly CoreView[] = [
  { id: "changes", icon: FilePen, nav: "main", order: 10, shortcut: "mod+1" },
  { id: "history", icon: GitGraph, nav: "main", order: 20, shortcut: "mod+2" },
  { id: "branches", icon: GitBranch, nav: "main", order: 30, shortcut: "mod+3" },
  { id: "stashes", icon: Archive, nav: "main", order: 40, shortcut: "mod+4" },
  { id: "tags", icon: Tag, nav: "main", order: 50, shortcut: "mod+5" },
  { id: "files", icon: FolderTree, nav: "main", order: 60, shortcut: "mod+6" },
  { id: "pulls", icon: GitPullRequest, nav: "main", order: 70, shortcut: "mod+7" },
  { id: "issues", icon: CircleDot, nav: "main", order: 80, shortcut: "mod+8" },
  { id: "worktrees", icon: Layers, nav: "tools", order: 10 },
  { id: "submodules", icon: PackageOpen, nav: "tools", order: 20 },
  { id: "lfs", icon: CloudDownload, nav: "tools", order: 30 },
  { id: "bisect", icon: Bug, nav: "tools", order: 40 },
  { id: "reflog", icon: History, nav: "tools", order: 50 },
  { id: "patches", icon: FileStack, nav: "tools", order: 60 },
  { id: "maintenance", icon: Wrench, nav: "tools", order: 70 },
  { id: "console", icon: SquareTerminal, nav: "tools", order: 80 },
];
