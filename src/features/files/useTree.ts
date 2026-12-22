import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import type { LastChange } from "@/bindings/LastChange";
import type { RepoPath } from "@/bindings/RepoPath";
import type { TreeEntry } from "@/bindings/TreeEntry";
import { getLastChanges, getTree, getWorktreeStatus } from "@/ipc/files";
import { cancelOperation } from "@/ipc/operation";
import { repoKey, useRepoQuery } from "@/ipc/queries";
import type { RepoId } from "@/ipc/types";
import { type Entry, worktreeEntries } from "./entries";

export const useWorktreeStatus = (repoId: RepoId, enabled: boolean) =>
  useRepoQuery(repoId, "status", ["files", "status"], () => getWorktreeStatus(repoId), { enabled });

/** The committed content of a folder. A repository without commits has none. */
async function committed(repoId: RepoId, revision: string | null, folder: RepoPath | null) {
  if (revision !== null) return getTree(repoId, revision, folder);
  return getTree(repoId, "HEAD", folder).catch((): TreeEntry[] => []);
}

/**
 * The folders that are open, each read on its own. `folders` holds those that were read; the root is "".
 */
export function useTree(repoId: RepoId, revision: string | null, open: readonly RepoPath[]) {
  const directories = useMemo<(RepoPath | null)[]>(() => [null, ...open], [open]);
  const isWorktree = revision === null;
  const status = useWorktreeStatus(repoId, isWorktree);
  const results = useQueries({
    queries: directories.map((folder) => ({
      // The working tree follows the status; a revision follows the refs.
      queryKey: repoKey(repoId, isWorktree ? "status" : "refs", "files", "tree", revision, folder),
      queryFn: () => committed(repoId, revision, folder),
    })),
  });
  const loaded = results.map((result) => result.data);
  const stamp = results.map((result) => result.dataUpdatedAt).join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stamp` says when a folder has been read
  const folders = useMemo(() => {
    const read = new Map<RepoPath | "", Entry[]>();
    const files = status.data?.files;
    if (isWorktree && !files) return read;
    directories.forEach((folder, i) => {
      const entries = loaded[i];
      if (!entries) return;
      read.set(folder ?? "", isWorktree ? worktreeEntries(entries, files ?? [], folder) : entries);
    });
    return read;
  }, [directories, stamp, status.data, isWorktree]);
  const root = results[0];
  return {
    folders,
    error: root?.error ?? (isWorktree ? status.error : null),
    isPending: !folders.has(""),
    retry: () => {
      void root?.refetch();
      if (isWorktree) void status.refetch();
    },
  };
}

/**
 * The last commit of each entry of the folders already on screen. Reading the history can take long: it is
 * asked for after the tree, and cancelled when it is no longer wanted.
 */
export function useLastChanges(repoId: RepoId, revision: string | null, folders: readonly (RepoPath | "")[]) {
  const results = useQueries({
    queries: folders.map((folder) => ({
      queryKey: repoKey(repoId, "refs", "files", "last", revision, folder),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const opId = crypto.randomUUID();
        signal.addEventListener("abort", () => void cancelOperation(opId).catch(() => {}));
        return getLastChanges(repoId, revision ?? "HEAD", folder || null, opId);
      },
    })),
  });
  const stamp = results.map((result) => result.dataUpdatedAt).join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stamp` says when a folder has been read
  const changes = useMemo(
    () =>
      new Map<RepoPath, LastChange>(
        results.flatMap((result) => result.data ?? []).map((it) => [it.path, it]),
      ),
    [stamp],
  );
  return { changes, isReading: results.some((result) => result.isFetching) };
}
