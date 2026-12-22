import { create } from "zustand";
import type { RepoId } from "@/ipc/types";

/** The files of the last export of each repository, to send them next. */
export const useExports = create<{ files: Record<RepoId, string[]> }>(() => ({ files: {} }));
export const rememberExport = (repoId: RepoId, paths: string[]) =>
  useExports.setState(({ files }) => ({ files: { ...files, [repoId]: paths } }));
