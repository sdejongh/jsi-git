import { QueryClient, type UseQueryResult, useQuery } from "@tanstack/react-query";
import { subscribe } from "./events";
import type { Registry, RepoId, Scope } from "./types";

/**
 * Data stays fresh until the watcher says otherwise, so there is no polling and no refetch on focus.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: Number.POSITIVE_INFINITY, retry: false, refetchOnWindowFocus: false },
    mutations: { retry: false },
  },
});

/** Key of data that belongs to a repository: `[repoId, scope, ...rest]`. */
export function repoKey(repoId: RepoId, scope: Scope, ...rest: readonly unknown[]) {
  return [repoId, scope, ...rest] as const;
}

/** Key of data that belongs to the application: `["app", ...rest]`. */
export function appKey(...rest: readonly unknown[]) {
  return ["app", ...rest] as const;
}

/** Key of the summary, which every scope can change. */
export function summaryKey(repoId: RepoId) {
  return [repoId, "summary"] as const;
}

export function invalidateRepo(repoId: RepoId, scopes: readonly Scope[]): void {
  for (const scope of scopes) void queryClient.invalidateQueries({ queryKey: [repoId, scope] });
  void queryClient.invalidateQueries({ queryKey: summaryKey(repoId) });
}

/**
 * Reads repository data and refreshes it when the watcher reports a change in `scope`.
 *
 *   const status = useRepoQuery(repoId, "status", [], () => getStatus(repoId));
 *
 * `name` tells apart several queries of one scope; include every parameter of `read`.
 */
export function useRepoQuery<T>(
  repoId: RepoId,
  scope: Scope,
  name: readonly unknown[],
  read: () => Promise<T>,
  options: { enabled?: boolean } = {},
): UseQueryResult<T> {
  return useQuery({ queryKey: repoKey(repoId, scope, ...name), queryFn: read, ...options });
}

/** Connects the changes reported by the backend to the query cache. Called once at startup. */
export function watchRepositories(): () => void {
  const stops = [
    subscribe("repo:changed", ({ repoId, scopes }) => invalidateRepo(repoId, scopes)),
    subscribe("registry:changed", (registry) => {
      queryClient.setQueryData<Registry>(appKey("registry"), registry);
    }),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
