import { create } from "zustand";
import type { RepoPath } from "@/bindings/RepoPath";
import type { RepoId } from "@/ipc/types";

export const viewId = "files";

export interface FilesState {
  /** Null for the working tree. */
  revision: string | null;
  expanded: readonly RepoPath[];
  filter: string;
  /** Opens every folder as it is read, so that the filter sees all of them. */
  isOpeningAll: boolean;
  /** The line to show in the file, from 1. */
  target: { path: RepoPath; line: number } | null;
}

export const initialFiles: FilesState = {
  revision: null,
  expanded: [],
  filter: "",
  isOpeningAll: false,
  target: null,
};

interface Store {
  repos: Record<RepoId, FilesState>;
  set: (repoId: RepoId, values: Partial<FilesState>) => void;
}

/** What the file view shows, by repository. For this session only. */
export const useFilesStore = create<Store>((set) => ({
  repos: {},
  set: (repoId, values) =>
    set(({ repos }) => ({
      repos: { ...repos, [repoId]: { ...(repos[repoId] ?? initialFiles), ...values } },
    })),
}));

export const useFiles = (repoId: RepoId) => useFilesStore((state) => state.repos[repoId] ?? initialFiles);
