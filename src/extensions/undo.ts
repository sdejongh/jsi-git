import i18n from "i18next";
import type { UndoConflict } from "@/bindings/UndoConflict";
import type { UndoOutcome } from "@/bindings/UndoOutcome";
import { confirmDestructive } from "@/components/ConfirmDialog";
import { retireUndo, toast } from "@/components/Toast";
import { translateOr } from "@/i18n";
import { redoLast, undoLast } from "@/ipc/operation";
import type { RepoId, Scope, UndoEntry } from "@/ipc/types";
import { runOperation } from "./actions";

const everything: Scope[] = ["status", "refs", "stash", "operation"];

/**
 * What an entry of the undo history did, such as "Delete branch: feat/login". An undo is recorded too, to be
 * redone: it is named after the operation it reverted, which `entries` holds.
 */
export function undoLabel(entry: UndoEntry, entries: readonly UndoEntry[]): string {
  let { operation, detail } = entry;
  for (let { reverts } = entry; reverts !== null; ) {
    const reverted = entries.find(({ id }) => id === reverts);
    if (!reverted) {
      // Too old to be kept: only its name is known.
      if (operation === "undo" && detail) [operation, detail] = [detail, null];
      break;
    }
    ({ operation, detail, reverts } = reverted);
  }
  const name = translateOr(`shell:undo.operations.${operation}`, "shell:undo.operations.other");
  return detail ? i18n.t("shell:undo.withDetail", { name, detail }) : name;
}

function describe(conflict: UndoConflict): string {
  switch (conflict.type) {
    case "ref":
      return i18n.t("shell:undo.changed.ref", {
        name: conflict.name.replace(/^refs\/(heads|remotes|tags)\//, ""),
      });
    case "file":
      return conflict.path;
    default:
      return i18n.t(`shell:undo.changed.${conflict.type}`);
  }
}

type Direction = "undo" | "redo";

async function revert(repoId: RepoId, direction: Direction): Promise<void> {
  const undoing = direction === "undo";
  // Their button would undo something else from now on.
  retireUndo();
  const run = (force: boolean): Promise<UndoOutcome | undefined> =>
    runOperation({
      repoId,
      title: i18n.t(undoing ? "shell:undo.running" : "shell:undo.redoing"),
      run: (opId) => (undoing ? undoLast : redoLast)(repoId, force, opId),
      refresh: everything,
    });
  let outcome = await run(false);
  if (outcome?.type === "changedSince") {
    const { conflicts } = outcome;
    const confirmed = await confirmDestructive({
      title: i18n.t(undoing ? "shell:undo.changed.title" : "shell:undo.changed.redoTitle"),
      description: i18n.t("shell:undo.changed.help"),
      losses: conflicts.map((conflict, i) => ({ key: String(i), label: describe(conflict) })),
      lossesTitle: i18n.t("shell:undo.changed.list"),
      confirmLabel: i18n.t(undoing ? "shell:undo.changed.confirm" : "shell:undo.changed.redoConfirm"),
    });
    if (!confirmed) return;
    outcome = await run(true);
  }
  if (outcome?.type === "done") {
    toast({ tone: "success", title: i18n.t(undoing ? "shell:undo.done" : "shell:undo.redone") });
  }
}

export const undoOperation = (repoId: RepoId) => revert(repoId, "undo");
export const redoOperation = (repoId: RepoId) => revert(repoId, "redo");
