import i18n from "i18next";
import { formatCommand } from "@/components/CommandPreview";
import { toast } from "@/components/Toast";
import { normalizeError } from "@/ipc/errors";
import { appKey, queryClient } from "@/ipc/queries";
import { fetchRemote } from "@/ipc/remote";
import type { Registry, RepoSummary } from "@/ipc/types";
import { useOperations } from "@/stores/operations";

const parallel = 4;

/** Fetches every repository that has a remote, or those of one group, and reports once at the end. */
export async function fetchAll(groupId?: string): Promise<void> {
  const registry = queryClient.getQueryData<Registry>(appKey("registry"));
  const queue = (registry?.repos ?? []).filter(
    (repo) => !repo.missing && repo.lastFetch !== null && (groupId === undefined || repo.groupId === groupId),
  );
  const total = queue.length;
  if (total === 0) return;
  const failed: string[] = [];
  const { start, finish } = useOperations.getState();

  const fetchOne = async (repo: RepoSummary) => {
    const opId = crypto.randomUUID();
    start({
      opId,
      repoId: repo.id,
      title: i18n.t("shell:sync.fetching", { name: repo.name }),
      command: formatCommand("fetch", "--prune"),
    });
    try {
      await fetchRemote(repo.id, opId);
      finish(opId, "done");
    } catch (cause) {
      const error = normalizeError(cause);
      finish(opId, error.kind === "Cancelled" ? "cancelled" : "failed", error);
      if (error.kind !== "Cancelled") failed.push(repo.name);
    }
  };
  const worker = async () => {
    for (let repo = queue.shift(); repo; repo = queue.shift()) await fetchOne(repo);
  };
  await Promise.all(Array.from({ length: parallel }, worker));
  if (failed.length > 0) {
    toast({
      tone: "danger",
      title: i18n.t("shell:sidebar.fetchFailed", { count: failed.length }),
      description: failed.join(", "),
    });
  } else {
    toast({ tone: "success", title: i18n.t("shell:sidebar.fetched", { count: total }) });
  }
}
