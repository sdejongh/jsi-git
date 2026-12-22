/** Ways back to what is not in the history any more. */
import i18n from "i18next";
import type { UndoConflict } from "@/bindings/UndoConflict";
import { confirmDestructive, formatCommand, openDialog, toast } from "@/components";
import { runOperation, undoOperation } from "@/extensions";
import { deleteReflogEntry, revertOperation } from "@/ipc/reflog";
import { getRepository } from "@/ipc/repo";
import { resetTo } from "@/ipc/reset";
import type { RepoId } from "@/ipc/types";
import { everything } from "@/sequencer/run";
import { CreateBranchDialog } from "./CreateBranchDialog";
import type { ReadEntry } from "./moves";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`recovery:${key}`, values);

/** Local changes are kept: git refuses rather than lose one. */
export function goBack(repoId: RepoId, oid: string): Promise<unknown> {
  const branch = getRepository(repoId)?.branch ?? "HEAD";
  const sha = oid.slice(0, 8);
  return runOperation({
    repoId,
    title: text("goBack.running", { branch }),
    command: formatCommand("reset", "--keep", sha),
    run: (opId) => resetTo(repoId, "keep", oid, opId),
    success: text("goBack.done", { branch, sha }),
    undoable: true,
    refresh: everything,
    onError: (error) => {
      if (error.kind !== "dirtyWorktree") return false;
      toast({ tone: "danger", title: text("goBack.dirty"), description: text("goBack.dirtyHelp") });
      return true;
    },
  });
}

export const createBranchOn = (repoId: RepoId, oid: string, subject: string) =>
  openDialog(<CreateBranchDialog repoId={repoId} oid={oid} subject={subject} />);

export async function deleteEntry(repoId: RepoId, reference: string | null, entry: ReadEntry): Promise<void> {
  const command = formatCommand("reflog", "delete", `${reference ?? "HEAD"}@{${entry.index}}`);
  const isSure = await confirmDestructive({
    title: text("delete.title"),
    description: text("delete.help"),
    losses: [{ key: entry.oid, label: entry.words, detail: `${entry.oid.slice(0, 8)} ${entry.subject}` }],
    lossesTitle: text("delete.list"),
    confirmLabel: text("delete.confirm"),
    command,
  });
  if (!isSure) return;
  await runOperation({
    repoId,
    title: text("delete.running"),
    command,
    run: () => deleteReflogEntry(repoId, reference, entry.index, true),
    success: text("delete.done"),
    refresh: ["refs"],
  });
}

export function describeConflict(conflict: UndoConflict): string {
  if (conflict.type === "file") return conflict.path;
  if (conflict.type !== "ref") return i18n.t(`shell:undo.changed.${conflict.type}`);
  return i18n.t("shell:undo.changed.ref", {
    name: conflict.name.replace(/^refs\/(heads|remotes|tags)\//, ""),
  });
}

/** Reverts one operation. What was changed since is only overwritten after a question. */
export async function revertEntry(repoId: RepoId, undoId: string, label: string): Promise<void> {
  const run = (force: boolean) =>
    runOperation({
      repoId,
      title: text("points.running", { label }),
      run: (opId) => revertOperation(repoId, undoId, force, opId),
      refresh: everything,
    });
  let outcome = await run(false);
  if (outcome?.type === "changedSince") {
    const isSure = await confirmDestructive({
      title: text("points.changed"),
      description: text("points.changedHelp"),
      losses: outcome.conflicts.map((conflict, i) => ({ key: String(i), label: describeConflict(conflict) })),
      lossesTitle: text("points.changedList"),
      confirmLabel: text("points.force"),
    });
    if (!isSure) return;
    outcome = await run(true);
  }
  if (outcome?.type !== "done") return;
  if (outcome.redo === null) toast({ title: text("points.nothing") });
  else
    toast({
      tone: "success",
      title: text("points.done", { label }),
      onUndo: () => void undoOperation(repoId),
    });
}
