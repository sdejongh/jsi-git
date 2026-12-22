import i18n from "i18next";
import type { UndoConflict } from "@/bindings/UndoConflict";
import type { UndoOutcome } from "@/bindings/UndoOutcome";
import { confirmDestructive } from "@/components/ConfirmDialog";
import { retireUndo, toast } from "@/components/Toast";
import { translateOr } from "@/i18n";
import { normalizeError } from "@/ipc/errors";
import { getUndoState, redoLast, undoLast } from "@/ipc/operation";
import { queryClient, summaryKey } from "@/ipc/queries";
import { getSummary } from "@/ipc/repo";
import type { RepoId, RepoSummary, Scope, UndoEntry } from "@/ipc/types";
import { reportError, runOperation } from "./actions";

const everything: Scope[] = ["status", "refs", "stash", "operation"];

/** The operation that an entry is about: that of an undo is what it reverted. */
function originOf(entry: UndoEntry, entries: readonly UndoEntry[]): UndoEntry | undefined {
  let origin: UndoEntry | undefined = entry;
  while (origin && origin.reverts !== null) {
    const { reverts }: UndoEntry = origin;
    origin = entries.find(({ id }) => id === reverts);
  }
  return origin;
}

/**
 * What an entry of the undo history did, such as "Delete branch: feat/login". An undo is recorded too, to be
 * redone: it is named after the operation it reverted, which `entries` holds.
 */
export function undoLabel(entry: UndoEntry, entries: readonly UndoEntry[]): string {
  const origin = originOf(entry, entries);
  let { operation, detail } = origin ?? entry;
  // Too old to be kept: only its name is known.
  if (!origin && operation === "undo" && detail) [operation, detail] = [detail, null];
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

export interface Reverted {
  repoId: RepoId;
  direction: Direction;
  /** What was undone or redone, such as "commit". */
  operation: string;
  /** The commit checked out with the operation in effect: before an undo, after a redo. */
  oid: string | null;
}
const listeners = new Set<(event: Reverted) => unknown>();

/** Tells after each undo and redo, once the summary of the repository is up to date. */
export function onReverted(listener: (event: Reverted) => unknown): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * Operations whose result others get with a push. Not a pull: undoing it only goes back behind the remote.
 */
const makesCommits = new Set([
  ...["commit", "amend", "merge", "mergeContinue", "cherryPick", "revert", "pickContinue"],
  ...["rebase", "rebaseContinue", "am", "amContinue", "rewrite"],
  // Skipping one commit goes on with the others.
  ...["pickSkip", "rebaseSkip", "amSkip", "quiltImport"],
]);

function confirmPublished(label: string, upstream: string): Promise<boolean> {
  return confirmDestructive({
    title: i18n.t("shell:undo.published.title", { upstream }),
    description: i18n.t("shell:undo.published.help", { name: label, upstream }),
    losses: [],
    confirmLabel: i18n.t("shell:undo.published.confirm"),
  });
}

/** The remote branch that already has what the entry did to the branch checked out. */
function publishedOn({ branch }: RepoSummary, { operation, changedRefs }: UndoEntry): string | null {
  const isIn = branch.upstream !== null && !branch.upstreamGone && branch.ahead === 0;
  const isMoved = changedRefs.includes(`refs/heads/${branch.name}`);
  return isIn && isMoved && makesCommits.has(operation) ? branch.upstream : null;
}

async function revert(repoId: RepoId, direction: Direction): Promise<void> {
  const undoing = direction === "undo";
  const [state, before] = await Promise.all([getUndoState(repoId), getSummary(repoId)]);
  const entry = state[direction];
  const origin = entry && originOf(entry, state.entries);
  if (undoing && origin) {
    const upstream = publishedOn(before, origin);
    if (upstream && !(await confirmPublished(undoLabel(origin, state.entries), upstream))) return;
  }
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
    const after = await queryClient.fetchQuery({
      queryKey: summaryKey(repoId),
      queryFn: () => getSummary(repoId),
      staleTime: 0,
    });
    const { oid } = (undoing ? before : after).branch;
    if (origin) for (const tell of listeners) tell({ repoId, direction, operation: origin.operation, oid });
    toast({ tone: "success", title: i18n.t(undoing ? "shell:undo.done" : "shell:undo.redone") });
  }
}

const start = (repoId: RepoId, direction: Direction) =>
  revert(repoId, direction).catch((error) => reportError(normalizeError(error), repoId));

export const undoOperation = (repoId: RepoId) => start(repoId, "undo");
export const redoOperation = (repoId: RepoId) => start(repoId, "redo");

/** Takes back several operations that were made as one, the last first. */
export async function undoOperations(repoId: RepoId, count: number): Promise<void> {
  if (count === 1) return undoOperation(repoId);
  const done = await runOperation({
    repoId,
    title: i18n.t("shell:undo.running"),
    run: async (opId) => {
      for (let i = 0; i < count; i++) {
        const outcome = await undoLast(repoId, false, `${opId}-${i}`);
        if (outcome.type === "changedSince") return false;
      }
      return true;
    },
    refresh: everything,
  });
  if (done) toast({ tone: "success", title: i18n.t("shell:undo.done") });
  // Something changed since: the usual way asks what to do.
  else if (done === false) await undoOperation(repoId);
}
