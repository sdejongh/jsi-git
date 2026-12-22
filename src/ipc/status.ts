import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { RepoId, StatusEntry } from "./types";

export const getStatus = (repoId: RepoId) => call<StatusEntry[]>("status_get", { repoId });
/** Unified diff text of one file. */
export const getFileDiff = (repoId: RepoId, path: string, staged: boolean) =>
  call<string>("diff_file", { repoId, path, staged });

export const useStatus = (repoId: RepoId) =>
  useRepoQuery(repoId, "status", ["entries"], () => getStatus(repoId));
