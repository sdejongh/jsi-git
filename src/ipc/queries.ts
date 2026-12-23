import {
  isCancelledError,
  type Query,
  QueryClient,
  type QueryKey,
  type UseQueryResult,
  useQuery,
} from "@tanstack/react-query";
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

/** Those to read again once the reading in progress ends. */
const outdated = new WeakSet<Query>();

/**
 * Reads again what is shown under a key, and the rest when it is next shown.
 *
 * A reading in progress may have started before the change. TanStack Query replaces it only if there was
 * already an answer: it keeps a first reading, and takes its answer as up to date. The change would then never
 * show, which happened to files edited just after opening a repository.
 */
function invalidate(queryKey: QueryKey): void {
  const readings = queryClient
    .getQueryCache()
    .findAll({ queryKey, fetchStatus: "fetching" })
    .map((query) => ({ query, promise: query.promise }));
  void queryClient.invalidateQueries({ queryKey });
  for (const { query, promise } of readings) {
    if (query.promise !== promise || outdated.has(query)) continue;
    outdated.add(query);
    const readAgain = (error?: unknown) => {
      outdated.delete(query);
      // One that the user stopped only starts again when asked for.
      const refetchType = isCancelledError(error) ? "none" : "active";
      void queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true, refetchType });
    };
    // Without options, this waits for the reading in progress.
    void query.fetch().then(() => readAgain(), readAgain);
  }
}

export function invalidateRepo(repoId: RepoId, scopes: readonly Scope[]): void {
  for (const scope of scopes) invalidate([repoId, scope]);
  invalidate(summaryKey(repoId));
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
