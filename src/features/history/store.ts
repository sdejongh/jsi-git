import { create } from "zustand";
import type { RepoId } from "@/ipc/types";
import { useViewPreference } from "@/stores/settings";
import { useWorkspace } from "@/stores/workspace";
import { type Filters, noFilters } from "./query";

export const viewId = "history";

/** Filters and searches belong to the session: they are not saved. */
interface HistoryState {
  filters: Record<RepoId, Filters>;
  /** The commit the list should scroll to, loading pages until it is there. */
  reveal: Record<RepoId, string | undefined>;
  setFilters: (repoId: RepoId, values: Partial<Filters>) => void;
  clearFilters: (repoId: RepoId) => void;
  setReveal: (repoId: RepoId, oid: string | undefined) => void;
}

export const useHistory = create<HistoryState>()((set) => ({
  filters: {},
  reveal: {},
  setFilters: (repoId, values) =>
    set(({ filters }) => ({
      filters: { ...filters, [repoId]: { ...(filters[repoId] ?? noFilters), ...values } },
    })),
  clearFilters: (repoId) => set(({ filters }) => ({ filters: { ...filters, [repoId]: noFilters } })),
  setReveal: (repoId, oid) => set(({ reveal }) => ({ reveal: { ...reveal, [repoId]: oid } })),
}));

/** Whether the files of a commit show as a list or as a tree. */
export const useFileLayout = () => useViewPreference<"list" | "tree">("history.fileLayout", "list");

export const useFilters = (repoId: RepoId) => useHistory((state) => state.filters[repoId] ?? noFilters);

/** Selects a commit and scrolls the history to it. */
export function showCommit(repoId: RepoId, oid: string): void {
  useWorkspace.getState().setSelection(repoId, viewId, [oid]);
  useHistory.getState().setReveal(repoId, oid);
}
