import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { RepoId } from "@/ipc/types";

export type ViewParams = Readonly<Record<string, unknown>>;

interface RepoWorkspace {
  /** Null means the start view of the current mode. */
  viewId: string | null;
  params: ViewParams;
}

interface WorkspaceState {
  tabs: RepoId[];
  activeTab: RepoId | null;
  /** Most recent last, for "Reopen closed tab". */
  closedTabs: RepoId[];
  repos: Record<RepoId, RepoWorkspace>;
  /** Selected keys by repository and view. Not saved between sessions. */
  selections: Record<string, string[]>;
  collapsedSections: string[];
  openTab: (repoId: RepoId) => void;
  closeTab: (repoId: RepoId) => void;
  reopenTab: () => void;
  moveTab: (repoId: RepoId, overId: RepoId) => void;
  cycleTab: (step: 1 | -1) => void;
  setView: (repoId: RepoId, viewId: string | null, params?: ViewParams) => void;
  setSelection: (repoId: RepoId, viewId: string, keys: string[]) => void;
  toggleSection: (id: string) => void;
  /** Forgets repositories that are no longer registered. */
  prune: (known: readonly RepoId[]) => void;
}

/** Which repositories are open, what each shows, and what is selected. */
export const useWorkspace = create<WorkspaceState>()(
  persist(
    (set) => ({
      tabs: [],
      activeTab: null,
      closedTabs: [],
      repos: {},
      selections: {},
      collapsedSections: [],
      openTab: (repoId) =>
        set((state) => ({
          tabs: state.tabs.includes(repoId) ? state.tabs : [...state.tabs, repoId],
          closedTabs: state.closedTabs.filter((id) => id !== repoId),
          activeTab: repoId,
        })),
      closeTab: (repoId) =>
        set((state) => {
          const index = state.tabs.indexOf(repoId);
          if (index === -1) return state;
          const tabs = state.tabs.filter((id) => id !== repoId);
          return {
            tabs,
            activeTab:
              state.activeTab === repoId ? (tabs[index] ?? tabs[index - 1] ?? null) : state.activeTab,
            closedTabs: [...state.closedTabs.filter((id) => id !== repoId), repoId].slice(-20),
          };
        }),
      reopenTab: () =>
        set((state) => {
          const repoId = state.closedTabs.at(-1);
          if (repoId === undefined) return state;
          return {
            tabs: [...state.tabs, repoId],
            activeTab: repoId,
            closedTabs: state.closedTabs.slice(0, -1),
          };
        }),
      moveTab: (repoId, overId) =>
        set((state) => {
          const from = state.tabs.indexOf(repoId);
          const to = state.tabs.indexOf(overId);
          if (from === -1 || to === -1) return state;
          const tabs = state.tabs.filter((id) => id !== repoId);
          tabs.splice(to, 0, repoId);
          return { tabs };
        }),
      cycleTab: (step) =>
        set((state) => {
          if (state.tabs.length === 0) return state;
          const index = state.tabs.indexOf(state.activeTab ?? "");
          return { activeTab: state.tabs[(index + step + state.tabs.length) % state.tabs.length] ?? null };
        }),
      setView: (repoId, viewId, params = {}) =>
        set((state) => ({ repos: { ...state.repos, [repoId]: { viewId, params } } })),
      setSelection: (repoId, viewId, keys) =>
        set((state) => ({ selections: { ...state.selections, [`${repoId}/${viewId}`]: keys } })),
      toggleSection: (id) =>
        set((state) => ({
          collapsedSections: state.collapsedSections.includes(id)
            ? state.collapsedSections.filter((section) => section !== id)
            : [...state.collapsedSections, id],
        })),
      prune: (known) =>
        set((state) => {
          const tabs = state.tabs.filter((id) => known.includes(id));
          if (tabs.length === state.tabs.length) return state;
          const activeTab = tabs.includes(state.activeTab ?? "") ? state.activeTab : (tabs[0] ?? null);
          return { tabs, activeTab, closedTabs: state.closedTabs.filter((id) => known.includes(id)) };
        }),
    }),
    {
      name: "workspace",
      version: 1,
      partialize: ({ tabs, activeTab, closedTabs, repos, collapsedSections }) => ({
        tabs,
        activeTab,
        closedTabs,
        repos,
        collapsedSections,
      }),
    },
  ),
);

const noKeys: string[] = [];

/** The selection of a view, shared by its list and its detail. */
export function useViewSelection(repoId: RepoId, viewId: string): [string[], (keys: string[]) => void] {
  const keys = useWorkspace((state) => state.selections[`${repoId}/${viewId}`] ?? noKeys);
  const setSelection = useWorkspace((state) => state.setSelection);
  return [keys, (next) => setSelection(repoId, viewId, next)];
}
