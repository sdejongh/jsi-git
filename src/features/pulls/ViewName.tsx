import { useEffect } from "react";
import { useHosted } from "@/components/forge";
import type { RepoId } from "@/ipc/types";
import { setViewTitle } from "@/stores/viewTitles";
import { useWorkspace } from "@/stores/workspace";

/** Names the view as the platform of the repository does. */
export function ViewName() {
  const repoId = useWorkspace((state) => state.activeTab);
  return repoId === null ? null : <Name repoId={repoId} />;
}

function Name({ repoId }: { repoId: RepoId }) {
  const platform = useHosted(repoId)?.account.platform;
  useEffect(() => {
    setViewTitle(repoId, "pulls", platform === "gitlab" ? "pulls:mergeRequests" : undefined);
  }, [repoId, platform]);
  return null;
}
