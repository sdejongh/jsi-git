import { CountBadge } from "@/components";
import { useRepository } from "@/ipc/repo";

export function ChangesBadge({ repoId }: { repoId: string }) {
  const repo = useRepository(repoId);
  if (!repo?.changes) return null;
  return <CountBadge count={repo.changes} tone={repo.conflicts > 0 ? "conflict" : "neutral"} />;
}
