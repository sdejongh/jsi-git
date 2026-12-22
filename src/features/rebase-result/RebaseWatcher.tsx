import { useEffect, useRef } from "react";
import { useRebaseState } from "@/ipc/conflict";
import { useRepositories } from "@/ipc/repo";
import type { RepoId } from "@/ipc/types";
import { useRebaseHistory } from "@/sequencer/rebases";

/** Notices the end of a rebase that stopped, whatever finished it: the banner, or a terminal. */
export function RebaseWatcher() {
  const repositories = useRepositories();
  const rebasing = repositories.filter(({ operation }) => operation?.kind === "rebase");
  const before = useRef<ReadonlySet<RepoId>>(new Set());
  useEffect(() => {
    const { last, finish, forget } = useRebaseHistory.getState();
    for (const { id, operation, branch, headSha } of repositories) {
      const record = last[id];
      if (!before.current.has(id) || operation !== null || !record || record.after !== null) continue;
      // Aborted, or left half way: there is nothing to compare.
      if (headSha === null || headSha === record.before || branch !== record.branch) forget(id);
      else finish(id, headSha);
    }
    before.current = new Set(
      repositories.filter(({ operation }) => operation?.kind === "rebase").map(({ id }) => id),
    );
  }, [repositories]);
  return rebasing.map(({ id }) => <Follow key={id} repoId={id} />);
}

/** Remembers where the branch was, for a rebase that was not started here. */
function Follow({ repoId }: { repoId: RepoId }) {
  const { data } = useRebaseState(repoId, true);
  useEffect(() => {
    if (!data?.originalHead) return;
    const { last, begin } = useRebaseHistory.getState();
    if (last[repoId]?.before === data.originalHead && last[repoId]?.after === null) return;
    const { branch, originalHead, onto } = data;
    begin(repoId, { branch, before: originalHead, from: onto, onto });
  }, [data, repoId]);
  return null;
}
