import { retirePushed } from "@/components/Toast";
import { queryClient } from "@/ipc/queries";
import type { RepoId, RepoSummary } from "@/ipc/types";

/**
 * Notices when the remote gets the commits of a branch, whoever pushed: a button, the console or a terminal.
 * The messages about these commits then stop offering Undo.
 */
export function watchPushes(): () => void {
  const last = new Map<RepoId, { name: string | null; isPublished: boolean }>();
  return queryClient.getQueryCache().subscribe(({ type, query }) => {
    const [repoId, kind] = query.queryKey as [RepoId, string];
    const summary = query.state.data as RepoSummary | undefined;
    if (type !== "updated" || kind !== "summary" || !summary) return;
    const { name, upstream, upstreamGone, ahead } = summary.branch;
    const isPublished = upstream !== null && !upstreamGone && ahead === 0;
    const before = last.get(repoId);
    last.set(repoId, { name, isPublished });
    if (isPublished && before?.name === name && !before.isPublished) retirePushed(repoId);
  });
}
