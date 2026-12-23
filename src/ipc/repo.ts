import { useQueries, useQuery } from "@tanstack/react-query";
import type { CloneOptions } from "@/bindings/CloneOptions";
import type { RepoPrograms } from "@/bindings/RepoPrograms";
import { call } from "./client";
import { normalizeError } from "./errors";
import { appKey, queryClient, summaryKey, useRepoQuery } from "./queries";
import type { RegisteredRepo, Registry, RepoGroup, RepoId, RepoInfo, RepoSummary, Repository } from "./types";

export const getRegistry = () => call<Registry>("repo_list");
export const getSummary = (repoId: RepoId) => call<RepoSummary>("repo_summary", { repoId });
export const getRepositoryInfo = (repoId: RepoId) => call<RepoInfo>("repo_info", { repoId });

/** Adds the repository that contains this path, or finds it if it is in the list already. */
export const addRepository = (path: string, groupId: string | null = null) =>
  call<RepoId>("repo_add", { path, groupId });
/** The repositories inside a folder. */
export const scanFolder = (path: string, maxDepth: number) => call<string[]>("repo_scan", { path, maxDepth });
export const createRepository = ({
  path,
  initialBranch,
  bare,
  groupId = null,
}: {
  path: string;
  initialBranch: string | null;
  bare: boolean;
  groupId?: string | null;
}) => call<RepoId>("repo_create", { path, initialBranch, bare, groupId });
export const cloneRepository = ({
  url,
  path,
  options,
  groupId = null,
  opId,
}: {
  url: string;
  path: string;
  options: CloneOptions;
  opId: string;
  groupId?: string | null;
}) => call<RepoId>("repo_clone", { url, path, options, groupId, opId });
/** What git could run in a repository, read from its files: nothing runs. */
export const getPrograms = (repoId: RepoId) => call<RepoPrograms>("repo_programs", { repoId });
/** Lets git run in a repository, and in the worktrees that share it, from now on. */
export const trustRepository = (repoId: RepoId) => call<void>("repo_trust", { repoId });
/** Forgets the trust in one of the `trustedFolders` of the list, and closes its tabs. */
export const distrustFolder = (path: string) => call<void>("repo_distrust", { path });
/** Removes the repository from the list. Files on disk are kept. */
export const forgetRepository = (repoId: RepoId) => call<void>("repo_forget", { repoId });
/** Null goes back to the name of the folder. */
export const renameRepository = (repoId: RepoId, name: string | null) =>
  call<void>("repo_rename", { repoId, name });
/** Tells where a repository that moved is now. */
export const relocateRepository = (repoId: RepoId, path: string) =>
  call<void>("repo_relocate", { repoId, path });
export const moveRepository = (repoId: RepoId, groupId: string | null, beforeId: RepoId | null) =>
  call<void>("repo_move", { repoId, groupId, beforeId });

/** Opens a tab if there is none, makes it the active one, and starts to watch the repository. */
export const openRepository = (repoId: RepoId) => call<void>("repo_open", { repoId });
/** Closes the tab. A neighbour becomes active. */
export const closeRepository = (repoId: RepoId) => call<void>("repo_close", { repoId });
export const moveTab = (repoId: RepoId, beforeId: RepoId | null) =>
  call<void>("tab_move", { repoId, beforeId });
/** Remembers the view of a repository for the next start. */
export const saveView = (repoId: RepoId, view: string | null) =>
  call<void>("repo_set_view", { repoId, view });

export const createGroup = (name: string) => call<RepoGroup>("group_create", { name });
export const renameGroup = (groupId: string, name: string) => call<void>("group_rename", { groupId, name });
export const collapseGroup = (groupId: string, collapsed: boolean) =>
  call<void>("group_set_collapsed", { groupId, collapsed });
export const moveGroup = (groupId: string, beforeId: string | null) =>
  call<void>("group_move", { groupId, beforeId });
/** Repositories of the group are kept, without a group. */
export const deleteGroup = (groupId: string) => call<void>("group_delete", { groupId });

export const registryKey = appKey("registry");
const emptyRegistry: Registry = {
  groups: [],
  repositories: [],
  openTabs: [],
  activeTab: null,
  trustedFolders: [],
};

/** Reads the list again. Needed only when the disk changed: the backend reports its own changes. */
export const refreshRegistry = () => queryClient.invalidateQueries({ queryKey: registryKey });
/** Reads the list now, whatever is already being read. */
export async function loadRegistry(): Promise<void> {
  await queryClient.cancelQueries({ queryKey: registryKey });
  queryClient.setQueryData(registryKey, await getRegistry());
}

/** Groups, repositories and tabs as saved, without the state of each repository. */
export function useRegistry() {
  const query = useQuery({ queryKey: registryKey, queryFn: getRegistry });
  return { ...query, data: query.data ?? emptyRegistry };
}

interface Live {
  data: RepoSummary | undefined;
  error: unknown;
}
const merged = new WeakMap<RegisteredRepo, { live: Live; repository: Repository }>();

/** Before the question of trust is answered, what was read earlier does not count any more. */
const nothingRead: Live = { data: undefined, error: null };

/** The same object comes back as long as neither side changed, so that rows are not drawn for nothing. */
function toRepository(repo: RegisteredRepo, read: Live): Repository {
  const live = repo.trusted ? read : nothingRead;
  const known = merged.get(repo);
  if (known && known.live.data === live.data && known.live.error === live.error) return known.repository;
  const { data } = live;
  const repository: Repository = {
    ...repo,
    bare: repo.kind === "bare",
    loaded: data !== undefined,
    error: live.error ? normalizeError(live.error) : null,
    branch: data?.branch.name ?? null,
    headSha: data?.branch.oid ?? null,
    upstream: data?.branch.upstream ?? null,
    upstreamGone: data?.branch.upstreamGone ?? false,
    ahead: data?.branch.ahead ?? 0,
    behind: data?.branch.behind ?? 0,
    changes: data?.changes ?? 0,
    conflicts: data?.conflicts ?? 0,
    stashCount: data?.stashCount ?? 0,
    operation: data?.operations[0] ?? null,
    lastFetch: data?.lastFetchedAt ?? null,
  };
  merged.set(repo, { live, repository });
  return repository;
}

const summaryQuery = (repo: RegisteredRepo) => ({
  queryKey: summaryKey(repo.id),
  queryFn: async () => {
    try {
      return await getSummary(repo.id);
    } catch (error) {
      // The folder may be gone: the list knows.
      void refreshRegistry();
      throw error;
    }
  },
  enabled: !repo.missing && repo.trusted,
});

/** Every repository with its live state, in the order of the list. */
export function useRepositories(): Repository[] {
  const { repositories } = useRegistry().data;
  return useQueries({
    queries: repositories.map(summaryQuery),
    combine: (results) =>
      repositories.map((repo, i) => {
        const { data, error } = results[i] ?? { data: undefined, error: null };
        return toRepository(repo, { data, error });
      }),
  });
}

export function useRepository(repoId: RepoId | null): Repository | null {
  return useRepositories().find((repo) => repo.id === repoId) ?? null;
}

/** For code outside React: what is known now. */
export function getRepositories(): Repository[] {
  const registry = queryClient.getQueryData<Registry>(registryKey) ?? emptyRegistry;
  return registry.repositories.map((repo) => {
    const state = queryClient.getQueryState<RepoSummary>(summaryKey(repo.id));
    return toRepository(repo, { data: state?.data, error: state?.error ?? null });
  });
}

export const getRepository = (repoId: RepoId | null): Repository | null =>
  getRepositories().find((repo) => repo.id === repoId) ?? null;

export const useRepositoryInfo = (repoId: RepoId) =>
  useRepoQuery(repoId, "config", ["info"], () => getRepositoryInfo(repoId));
