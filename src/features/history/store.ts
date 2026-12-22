import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { RepoId } from "@/ipc/types";
import { useWorkspace } from "@/stores/workspace";
import { type Filters, noFilters } from "./query";

export const viewId = "history";

interface HistoryState {
  filters: Record<RepoId, Filters>;
  /** The commit the list should scroll to, loading pages until it is there. */
  reveal: Record<RepoId, string | undefined>;
  fileLayout: "list" | "tree";
  setFilters: (repoId: RepoId, values: Partial<Filters>) => void;
  clearFilters: (repoId: RepoId) => void;
  setReveal: (repoId: RepoId, oid: string | undefined) => void;
  setFileLayout: (layout: "list" | "tree") => void;
}

export const useHistory = create<HistoryState>()(
  persist(
    (set) => ({
      filters: {},
      reveal: {},
      fileLayout: "list",
      setFilters: (repoId, values) =>
        set(({ filters }) => ({
          filters: { ...filters, [repoId]: { ...(filters[repoId] ?? noFilters), ...values } },
        })),
      clearFilters: (repoId) => set(({ filters }) => ({ filters: { ...filters, [repoId]: noFilters } })),
      setReveal: (repoId, oid) => set(({ reveal }) => ({ reveal: { ...reveal, [repoId]: oid } })),
      setFileLayout: (fileLayout) => set({ fileLayout }),
    }),
    // Filters and searches belong to the session; only the preference is kept.
    { name: "history", version: 1, partialize: ({ fileLayout }) => ({ fileLayout }) },
  ),
);

export const useFilters = (repoId: RepoId) => useHistory((state) => state.filters[repoId] ?? noFilters);

/** Selects a commit and scrolls the history to it. */
export function showCommit(repoId: RepoId, oid: string): void {
  useWorkspace.getState().setSelection(repoId, viewId, [oid]);
  useHistory.getState().setReveal(repoId, oid);
}
