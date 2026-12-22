import i18n from "i18next";
import type { NotesMergeStrategy } from "@/bindings/NotesMergeStrategy";
import { confirmDestructive, formatCommand, openDialog, toast } from "@/components";
import { navigate, runOperation } from "@/extensions";
import {
  abortNotesMerge,
  appendNote,
  commitNotesMerge,
  copyNote,
  mergeNotes,
  pruneNotes,
  removeNote,
  setNote,
} from "@/ipc/notes";
import type { RepoId } from "@/ipc/types";
import { NoteDialog } from "./NoteDialog";
import { shortName } from "./namespaces";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`notes:${key}`, values);

/** Runs a change that a restore point covers. */
async function change(
  repoId: RepoId,
  namespace: string,
  args: string[],
  run: () => Promise<unknown>,
  success: string,
): Promise<boolean> {
  const isDone = await runOperation({
    repoId,
    title: text("changing"),
    command: formatCommand("notes", `--ref=${shortName(namespace)}`, ...args),
    run: async () => {
      await run();
      return true;
    },
    success,
    undoable: true,
    refresh: ["refs"],
  });
  return isDone ?? false;
}

export const writeNote = (repoId: RepoId, namespace: string, object: string, note: string, isNew: boolean) =>
  change(
    repoId,
    namespace,
    ["add", "--force", object.slice(0, 8)],
    () => setNote(repoId, namespace, object, note),
    text(isNew ? "added" : "saved"),
  );

export const extendNote = (repoId: RepoId, namespace: string, object: string, note: string) =>
  change(
    repoId,
    namespace,
    ["append", object.slice(0, 8)],
    () => appendNote(repoId, namespace, object, note),
    text("saved"),
  );

export const dropNote = (repoId: RepoId, namespace: string, object: string) =>
  change(
    repoId,
    namespace,
    ["remove", object.slice(0, 8)],
    () => removeNote(repoId, namespace, object),
    text("removed"),
  );

export const copyNoteTo = (repoId: RepoId, namespace: string, from: string, to: string, force: boolean) =>
  change(
    repoId,
    namespace,
    ["copy", ...(force ? ["--force"] : []), from.slice(0, 8), to],
    () => copyNote(repoId, namespace, from, to, force),
    text("copied"),
  );

export const forgetOrphans = (repoId: RepoId, namespace: string) =>
  change(repoId, namespace, ["prune"], () => pruneNotes(repoId, namespace), text("pruned"));

/** Merges the notes of another list. What git cannot decide is left to the view. */
export async function mergeInto(
  repoId: RepoId,
  namespace: string,
  source: string,
  strategy: NotesMergeStrategy,
): Promise<boolean> {
  const conflicts = await runOperation({
    repoId,
    title: text("merge.running"),
    command: formatCommand(
      "notes",
      `--ref=${shortName(namespace)}`,
      "merge",
      `--strategy=${strategy === "catSortUniq" ? "cat_sort_uniq" : strategy}`,
      shortName(source),
    ),
    run: (opId) => mergeNotes(repoId, namespace, source, strategy, opId),
    refresh: ["refs"],
  });
  if (!conflicts) return false;
  if (conflicts.length > 0) {
    toast({ tone: "info", title: text("merge.toDecide", { count: conflicts.length }) });
    navigate("notes", {}, repoId);
    return true;
  }
  toast({
    tone: "success",
    title: text("merge.done"),
    onUndo: () => void import("@/extensions/undo").then(({ undoOperation }) => undoOperation(repoId)),
  });
  return true;
}

export async function finishMerge(repoId: RepoId): Promise<void> {
  await runOperation({
    repoId,
    title: text("merge.running"),
    command: formatCommand("notes", "merge", "--commit"),
    run: () => commitNotesMerge(repoId),
    success: text("merge.done"),
    undoable: true,
    refresh: ["refs"],
  });
}

export async function abandonMerge(repoId: RepoId, objects: readonly string[]): Promise<void> {
  const command = formatCommand("notes", "merge", "--abort");
  const isSure = await confirmDestructive({
    title: text("merge.abortTitle"),
    description: text("merge.abortHelp"),
    lossesTitle: text("merge.abortList"),
    losses: objects.map((object) => ({ key: object, label: <code>{object.slice(0, 12)}</code> })),
    confirmLabel: text("merge.abort"),
    command,
  });
  if (!isSure) return;
  await runOperation({
    repoId,
    title: text("merge.running"),
    command,
    run: () => abortNotesMerge(repoId, true),
    success: text("merge.aborted"),
    refresh: ["refs"],
  });
}

export const openNote = (repoId: RepoId, object: string, subject?: string, namespace?: string) =>
  openDialog(<NoteDialog repoId={repoId} object={object} subject={subject} namespace={namespace} />);
