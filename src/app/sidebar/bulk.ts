import i18n from "i18next";
import { formatCommand } from "@/components/CommandPreview";
import { toast } from "@/components/Toast";
import { normalizeError } from "@/ipc/errors";
import { invalidateRepo } from "@/ipc/queries";
import { fetchRemote } from "@/ipc/remote";
import { getRepositories } from "@/ipc/repo";
import type { Repository } from "@/ipc/types";
import { useOperations } from "@/stores/operations";

const parallel = 4;

/** Fetches every repository that has a remote, or those of one group, and reports once at the end. */
export async function fetchAll(groupId?: string): Promise<void> {
  const queue = getRepositories().filter(
    (repo) =>
      !repo.missing && repo.trusted && !repo.error && (groupId === undefined || repo.groupId === groupId),
  );
  const total = queue.length;
  if (total === 0) return;
  const failed: string[] = [];
  const { start, finish } = useOperations.getState();

  const fetchOne = async (repo: Repository) => {
    const opId = crypto.randomUUID();
    start({
      opId,
      repoId: repo.id,
      title: i18n.t("shell:sync.fetching", { name: repo.name }),
      command: formatCommand("fetch", "--all"),
    });
    try {
      await fetchRemote(repo.id, opId);
      finish(opId, "done");
      invalidateRepo(repo.id, ["refs"]);
    } catch (cause) {
      const error = normalizeError(cause);
      finish(opId, error.kind === "cancelled" ? "cancelled" : "failed", error);
      if (error.kind !== "cancelled") failed.push(repo.name);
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
