import { create } from "zustand";
import type { RepoId } from "@/ipc/types";
import { createPreferences } from "@/stores/settings";

export const viewId = "changes";

interface ChangesPreferences {
  layout: "list" | "tree";
  /** Lists ignored files in a group of their own. */
  showIgnored: boolean;
}

export const changesPreferences = createPreferences<ChangesPreferences>("changes", {
  layout: "list",
  showIgnored: false,
});

/** Belongs to the session: it is not saved. */
interface ChangesState {
  /** Folders closed in the tree, by repository. */
  closedFolders: Record<RepoId, readonly string[]>;
  /** What the list is narrowed to, by repository. Null when the field is closed. */
  filters: Record<RepoId, string | null>;
  setClosedFolders: (repoId: RepoId, keys: readonly string[]) => void;
  setFilter: (repoId: RepoId, filter: string | null) => void;
}

export const useChangesStore = create<ChangesState>()((set) => ({
  closedFolders: {},
  filters: {},
  setClosedFolders: (repoId, keys) =>
    set(({ closedFolders }) => ({ closedFolders: { ...closedFolders, [repoId]: keys } })),
  setFilter: (repoId, filter) => set(({ filters }) => ({ filters: { ...filters, [repoId]: filter } })),
}));
