import { hashKey } from "@tanstack/react-query";
import { useCallback } from "react";
import { create } from "zustand";
import { queryClient } from "@/ipc/queries";
import { closeRepository, loadRegistry, moveTab, openRepository, registryKey, saveView } from "@/ipc/repo";
import type { Registry, RepoId } from "@/ipc/types";
import { createWriter } from "./writer";

export type ViewParams = Readonly<Record<string, unknown>>;

interface RepoWorkspace {
  /** Null means the start view of the current mode. */
  viewId: string | null;
  params: ViewParams;
}

interface WorkspaceState {
  tabs: RepoId[];
  activeTab: RepoId | null;
  /** Most recent last, for "Reopen closed tab". Not saved between sessions, like the selections. */
  closedTabs: RepoId[];
  repos: Record<RepoId, RepoWorkspace>;
  /** Selected keys by repository and view. */
  selections: Record<string, string[]>;
  openTab: (repoId: RepoId) => void;
  closeTab: (repoId: RepoId) => void;
  reopenTab: () => void;
  moveTab: (repoId: RepoId, overId: RepoId) => void;
  cycleTab: (step: 1 | -1) => void;
  setView: (repoId: RepoId, viewId: string | null, params?: ViewParams) => void;
  setSelection: (repoId: RepoId, viewId: string, keys: string[]) => void;
}

/** The list can still hold what the user has just changed: it is read again before being followed. */
const writer = createWriter(loadRegistry);

/**
 * Which repositories are open, what each shows, and what is selected. The tabs and the views belong to the
 * backend: they change here at once, then there.
 */
export const useWorkspace = create<WorkspaceState>()((set, get) => {
  const show = (repoId: RepoId) => {
    set(({ tabs, closedTabs }) => ({
      tabs: tabs.includes(repoId) ? tabs : [...tabs, repoId],
      closedTabs: closedTabs.filter((id) => id !== repoId),
      activeTab: repoId,
    }));
    void writer.write(() => openRepository(repoId));
  };
  return {
    tabs: [],
    activeTab: null,
    closedTabs: [],
    repos: {},
    selections: {},
    openTab: (repoId) => {
      if (get().activeTab !== repoId) show(repoId);
    },
    closeTab: (repoId) => {
      const { tabs, activeTab, closedTabs } = get();
      const index = tabs.indexOf(repoId);
      if (index === -1) return;
      const remaining = tabs.filter((id) => id !== repoId);
      set({
        tabs: remaining,
        // The neighbour that the backend chooses too.
        activeTab: activeTab === repoId ? (remaining[index] ?? remaining.at(-1) ?? null) : activeTab,
        closedTabs: [...closedTabs.filter((id) => id !== repoId), repoId].slice(-20),
      });
      void writer.write(() => closeRepository(repoId));
    },
    reopenTab: () => {
      const repoId = get().closedTabs.at(-1);
      if (repoId !== undefined) show(repoId);
    },
    moveTab: (repoId, overId) => {
      const { tabs } = get();
      const to = tabs.indexOf(overId);
      if (!tabs.includes(repoId) || to === -1) return;
      const moved = tabs.filter((id) => id !== repoId);
      moved.splice(to, 0, repoId);
      set({ tabs: moved });
      void writer.write(() => moveTab(repoId, moved[to + 1] ?? null));
    },
    cycleTab: (step) => {
      const { tabs, activeTab } = get();
      const index = tabs.indexOf(activeTab ?? "");
      const next = tabs[(index + step + tabs.length) % tabs.length];
      if (next !== undefined && next !== activeTab) show(next);
    },
    setView: (repoId, viewId, params = {}) => {
      const previous = get().repos[repoId]?.viewId ?? null;
      set((state) => ({ repos: { ...state.repos, [repoId]: { viewId, params } } }));
      if (previous !== viewId) void writer.write(() => saveView(repoId, viewId));
    },
    setSelection: (repoId, viewId, keys) =>
      set((state) => ({ selections: { ...state.selections, [`${repoId}/${viewId}`]: keys } })),
  };
});

/** Takes the tabs, and the last view of repositories not seen yet, from the list of the backend. */
function follow(registry: Registry): void {
  const known = new Set(registry.repositories.map((repo) => repo.id));
  useWorkspace.setState((state) => {
    const repos = { ...state.repos };
    for (const { id, lastView } of registry.repositories) repos[id] ??= { viewId: lastView, params: {} };
    return {
      tabs: registry.openTabs,
      activeTab: registry.activeTab,
      closedTabs: state.closedTabs.filter((id) => known.has(id) && !registry.openTabs.includes(id)),
      repos,
    };
  });
}

/** Reads the list of repositories, and follows it from then on. Called once, before rendering. */
export async function loadWorkspace(): Promise<void> {
  queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    if (event.query.queryHash !== hashKey(registryKey) || writer.isBusy()) return;
    follow(event.query.state.data as Registry);
  });
  await loadRegistry();
}

const noKeys: string[] = [];

/** The selection of a view, shared by its list and its detail. */
export function useViewSelection(repoId: RepoId, viewId: string): [string[], (keys: string[]) => void] {
  const keys = useWorkspace((state) => state.selections[`${repoId}/${viewId}`] ?? noKeys);
  const setSelection = useWorkspace((state) => state.setSelection);
  // The same function each time: effects depend on it.
  const select = useCallback(
    (next: string[]) => setSelection(repoId, viewId, next),
    [setSelection, repoId, viewId],
  );
  return [keys, select];
}
