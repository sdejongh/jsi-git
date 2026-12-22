import { CountBadge } from "@/components";
import { useRepository } from "@/ipc/repo";
import type { RepoId } from "@/ipc/types";

export function ConflictsBadge({ repoId }: { repoId: RepoId }) {
  const count = useRepository(repoId)?.conflicts ?? 0;
  return count > 0 ? <CountBadge count={count} tone="conflict" /> : null;
}
