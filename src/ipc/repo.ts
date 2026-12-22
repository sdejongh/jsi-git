import { useQuery } from "@tanstack/react-query";
import { call } from "./client";
import { appKey } from "./queries";
import type { Registry, RepoDetails, RepoGroup, RepoId, RepoSummary } from "./types";

export const getRegistry = () => call<Registry>("repo_list");
export const addRepository = (path: string, groupId: string | null = null) =>
  call<RepoSummary>("repo_add", { path, groupId });
export const createRepository = (options: { path: string; initialBranch: string; bare: boolean }) =>
  call<RepoSummary>("repo_create", options);
export const cloneRepository = (options: { url: string; path: string; opId: string }) =>
  call<RepoSummary>("repo_clone", options);
/** Removes the repository from the list. Files on disk are kept. */
export const forgetRepository = (repoId: RepoId) => call<void>("repo_forget", { repoId });
export const moveRepository = (repoId: RepoId, groupId: string | null, beforeId: RepoId | null) =>
  call<void>("repo_move", { repoId, groupId, beforeId });
export const getRepositoryDetails = (repoId: RepoId) => call<RepoDetails>("repo_details", { repoId });
/** Starts and stops the file watcher of a repository shown in a tab. */
export const openRepository = (repoId: RepoId) => call<void>("repo_open", { repoId });
export const closeRepository = (repoId: RepoId) => call<void>("repo_close", { repoId });

export const createGroup = (name: string) => call<RepoGroup>("group_create", { name });
export const renameGroup = (groupId: string, name: string) => call<void>("group_rename", { groupId, name });
/** Repositories of the group are kept, without a group. */
export const deleteGroup = (groupId: string) => call<void>("group_delete", { groupId });

const emptyRegistry: Registry = { groups: [], repos: [] };

export function useRegistry() {
  const query = useQuery({ queryKey: appKey("registry"), queryFn: getRegistry });
  return { ...query, data: query.data ?? emptyRegistry };
}

export function useRepository(repoId: RepoId | null): RepoSummary | null {
  const { data } = useRegistry();
  return data.repos.find((repo) => repo.id === repoId) ?? null;
}
