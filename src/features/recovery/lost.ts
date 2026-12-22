import i18n from "i18next";
import { create } from "zustand";
import type { LostCommit } from "@/bindings/LostCommit";
import { formatCommand } from "@/components";
import { runOperation } from "@/extensions";
import { cancelOperation } from "@/ipc/operation";
import { findLostCommits } from "@/ipc/reflog";
import type { RepoId } from "@/ipc/types";

export const lostLimit = 2000;

interface Search {
  /** Null once it is over. */
  opId: string | null;
  /** Null when it never ended. */
  commits: LostCommit[] | null;
}

/**
 * Kept while the application runs: reading every object can take minutes, and must neither start by itself
 * nor stop when the user looks elsewhere.
 */
export const useLost = create<{ searches: Record<RepoId, Search> }>(() => ({ searches: {} }));
const put = (repoId: RepoId, search: Search) =>
  useLost.setState(({ searches }) => ({ searches: { ...searches, [repoId]: search } }));

export async function searchLost(repoId: RepoId): Promise<void> {
  const before = useLost.getState().searches[repoId];
  if (before?.opId) return;
  const commits = await runOperation({
    repoId,
    title: i18n.t("recovery:lost.running"),
    command: formatCommand("fsck", "--lost-found"),
    run: (opId) => {
      put(repoId, { opId, commits: before?.commits ?? null });
      return findLostCommits(repoId, lostLimit, opId);
    },
    refresh: [],
  });
  put(repoId, { opId: null, commits: commits ?? before?.commits ?? null });
}

export function cancelSearch(repoId: RepoId): void {
  const opId = useLost.getState().searches[repoId]?.opId;
  if (opId) void cancelOperation(opId);
}
