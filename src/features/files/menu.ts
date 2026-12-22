import i18n from "i18next";
import { Archive, Copy, FolderOpen } from "lucide-react";
import { createElement } from "react";
import type { RepoPath } from "@/bindings/RepoPath";
import { displayPath, type MenuEntry, openDialog, toast } from "@/components";
import { type Targets, targetMenuEntries } from "@/extensions";
import type { RepoId } from "@/ipc/types";
import { ArchiveDialog } from "./ArchiveDialog";
import type { Entry } from "./entries";
import { initialFiles, useFilesStore } from "./store";

/** The exact path, not the one shown: only invalid bytes cannot be put in the clipboard. */
export async function copyPath(path: RepoPath): Promise<void> {
  await navigator.clipboard.writeText(path.includes("\0") ? displayPath(path) : path);
  toast({ title: i18n.t("components:copied"), tone: "success", duration: 2000 });
}

/** What other features are told about a file shown here. */
export function fileTarget(repoId: RepoId, revision: string | null, entry: Entry): Targets["file"] {
  // Both names of the previous path: the contract of the target uses one of them.
  const file = {
    path: entry.path,
    origPath: entry.originalPath ?? null,
    originalPath: entry.originalPath ?? null,
    kind: (entry.mark === "untracked" ? "untracked" : "modified") as "modified",
  };
  return { repoId, area: "revision", sha: revision ?? undefined, files: [file] };
}

export function fileMenu(repoId: RepoId, revision: string | null, entry: Entry): MenuEntry[] {
  if (entry.kind !== "directory") return targetMenuEntries("file", fileTarget(repoId, revision, entry));
  const { set, repos } = useFilesStore.getState();
  const expanded = (repos[repoId] ?? initialFiles).expanded;
  const isOpen = expanded.includes(entry.path);
  return [
    {
      id: "toggle",
      icon: FolderOpen,
      label: i18n.t(isOpen ? "files:menu.closeFolder" : "files:menu.openFolder"),
      onSelect: () =>
        set(repoId, {
          expanded: isOpen ? expanded.filter((path) => path !== entry.path) : [...expanded, entry.path],
        }),
    },
    {
      id: "export",
      icon: Archive,
      label: i18n.t("files:menu.exportFolder"),
      onSelect: () => void openDialog(createElement(ArchiveDialog, { repoId, revision, folder: entry.path })),
    },
    { id: "copy", icon: Copy, label: i18n.t("files:copyPath"), onSelect: () => void copyPath(entry.path) },
  ];
}
