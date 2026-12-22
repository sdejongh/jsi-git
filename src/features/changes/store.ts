import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { RepoId } from "@/ipc/types";

export const viewId = "changes";

interface ChangesState {
  layout: "list" | "tree";
  /** Lists ignored files in a group of their own. */
  showIgnored: boolean;
  /** Folders closed in the tree, by repository. Not saved. */
  closedFolders: Record<RepoId, readonly string[]>;
  /** What the list is narrowed to, by repository. Null when the field is closed. Not saved. */
  filters: Record<RepoId, string | null>;
  setLayout: (layout: "list" | "tree") => void;
  setShowIgnored: (showIgnored: boolean) => void;
  setClosedFolders: (repoId: RepoId, keys: readonly string[]) => void;
  setFilter: (repoId: RepoId, filter: string | null) => void;
}

export const useChangesStore = create<ChangesState>()(
  persist(
    (set) => ({
      layout: "list",
      showIgnored: false,
      closedFolders: {},
      filters: {},
      setLayout: (layout) => set({ layout }),
      setShowIgnored: (showIgnored) => set({ showIgnored }),
      setClosedFolders: (repoId, keys) =>
        set(({ closedFolders }) => ({ closedFolders: { ...closedFolders, [repoId]: keys } })),
      setFilter: (repoId, filter) => set(({ filters }) => ({ filters: { ...filters, [repoId]: filter } })),
    }),
    {
      name: "changes",
      version: 1,
      partialize: ({ layout, showIgnored }) => ({ layout, showIgnored }),
    },
  ),
);
