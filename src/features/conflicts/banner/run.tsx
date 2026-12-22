import i18n from "i18next";
import type { AmOutcome } from "@/bindings/AmOutcome";
import type { ContinueOptions } from "@/bindings/ContinueOptions";
import type { OperationResult } from "@/bindings/OperationResult";
import type { StopReason } from "@/bindings/StopReason";
import { formatCommand, openDialog, toast } from "@/components";
import { navigate, runOperation, undoOperation } from "@/extensions";
import {
  abortInProgress,
  continueAm,
  continueMerge,
  continuePick,
  continueRebase,
  isErrorKind,
  listRestorePoints,
  quitInProgress,
  type RestorePoint,
  restorePoint,
  skipAm,
  skipPick,
  skipRebase,
} from "@/ipc/conflict";
import type { RepoId, Scope } from "@/ipc/types";
import { useUi } from "@/stores/ui";
import { viewId } from "../actions";
import type { Situation } from "../model/sides";
import type { OperationView } from "../useOperation";
import { BlockedDialog, EmptyCommitDialog } from "./dialogs";

const everything: Scope[] = ["status", "refs", "stash", "operation"];
const text = (key: string, values?: Record<string, unknown>) => i18n.t(`conflicts:${key}`, values ?? {});

/** The commands that act on each kind of operation. A stash has none: it is over as soon as it is applied. */
const domains = {
  merge: { domain: "merge", git: "merge", canSkip: false },
  rebase: { domain: "rebase", git: "rebase", canSkip: true },
  cherryPick: { domain: "pick", git: "cherry-pick", canSkip: true },
  revert: { domain: "pick", git: "revert", canSkip: true },
  am: { domain: "am", git: "am", canSkip: true },
} as const;

type Pending = keyof typeof domains;
export const isPendingOperation = (situation: Situation): situation is Pending => situation in domains;
export const canSkip = (situation: Situation): boolean =>
  isPendingOperation(situation) && domains[situation].canSkip;

type Refusal = "emptyCommit" | "unmergedFiles";

/**
 * Goes on with the operation. When something is missing, says what instead of failing: files still in
 * conflict, or a commit that would change nothing.
 */
export async function continueOperation(
  repoId: RepoId,
  operation: Pick<OperationView, "info" | "files" | "rebase">,
  options: ContinueOptions = {},
): Promise<void> {
  const { situation } = operation.info;
  if (!isPendingOperation(situation)) return;
  const files = operation.files ?? [];
  if (files.length > 0) {
    await openDialog(<BlockedDialog repoId={repoId} files={files} />);
    return;
  }
  // A rebase drops such a commit without a word, so ask before.
  if (operation.rebase?.reason === "emptyCommit" && options.allowEmpty === undefined) {
    await askAboutEmptyCommit(repoId, operation, options);
    return;
  }
  const { domain, git } = domains[situation];
  const run = (opId: string): Promise<OperationResult | AmOutcome> => {
    if (domain === "merge") return continueMerge(repoId, options, opId);
    if (domain === "rebase") return continueRebase(repoId, options, opId);
    return domain === "pick" ? continuePick(repoId, options, opId) : continueAm(repoId, opId);
  };
  const result = await runOperation({
    repoId,
    title: text("run.continue"),
    command: formatCommand(git, "--continue"),
    run: async (opId): Promise<OperationResult | AmOutcome | Refusal> => {
      try {
        return await run(opId);
      } catch (error) {
        if (isErrorKind(error, "nothingToCommit")) return "emptyCommit";
        if (isErrorKind(error, "unmergedFiles")) return "unmergedFiles";
        throw error;
      }
    },
    refresh: everything,
  });
  if (result === "emptyCommit") await askAboutEmptyCommit(repoId, operation, options);
  else if (result === "unmergedFiles") navigate(viewId, {}, repoId);
  else if (result) report(repoId, situation, result);
}

async function askAboutEmptyCommit(
  repoId: RepoId,
  operation: Pick<OperationView, "info" | "files" | "rebase">,
  options: ContinueOptions,
) {
  const { situation } = operation.info;
  const answer = await openDialog<"skip" | "keep">(
    <EmptyCommitDialog canSkip={canSkip(situation)} canKeep={situation !== "am"} />,
  );
  if (answer === "skip") await skipCommit(repoId, situation);
  if (answer === "keep") await continueOperation(repoId, operation, { ...options, allowEmpty: true });
}

/** Leaves out the commit or patch being applied and goes on with the next one. */
export async function skipCommit(repoId: RepoId, situation: Situation): Promise<void> {
  if (!isPendingOperation(situation) || situation === "merge") return;
  const { domain, git } = domains[situation];
  const result = await runOperation<OperationResult | AmOutcome>({
    repoId,
    title: text("run.skip"),
    command: formatCommand(git, "--skip"),
    run: (opId) => {
      if (domain === "rebase") return skipRebase(repoId, opId);
      return domain === "pick" ? skipPick(repoId, opId) : skipAm(repoId, opId);
    },
    refresh: everything,
  });
  if (result) report(repoId, situation, result, true);
}

/** Goes back to before the operation. */
export async function abortOperation(repoId: RepoId, situation: Situation): Promise<void> {
  if (!isPendingOperation(situation)) return;
  const { domain, git } = domains[situation];
  await runOperation({
    repoId,
    title: text("run.abort"),
    command: formatCommand(git, "--abort"),
    run: (opId) => abortInProgress(repoId, domain, opId),
    success: text(`done.aborted.${situation}`),
    undoable: true,
    refresh: everything,
  });
}

/** Ends the operation where it is, without going back. */
export async function quitOperation(repoId: RepoId, situation: Situation): Promise<void> {
  if (!isPendingOperation(situation)) return;
  const { domain, git } = domains[situation];
  await runOperation({
    repoId,
    title: text("run.quit"),
    command: formatCommand(git, "--quit"),
    run: (opId) => quitInProgress(repoId, domain, opId),
    success: text("done.quit"),
    refresh: everything,
  });
}

function report(
  repoId: RepoId,
  situation: Pending,
  result: OperationResult | AmOutcome,
  wasSkipped = false,
): void {
  const outcome = "outcome" in result ? result.outcome : result;
  const output = "outcome" in result ? result.output : "message" in result ? result.message : "";
  if (outcome.type === "stopped") {
    const reason: StopReason = "reason" in outcome ? outcome.reason : "conflicts";
    if (reason === "conflicts") {
      const count = "conflicts" in outcome ? outcome.conflicts.length : 0;
      toast({ title: text("stopped.title"), description: text("stopped.conflicts", { count }) });
      navigate(viewId, {}, repoId);
    } else {
      const isFailure = reason === "commitRefused" || reason === "execFailed" || reason === "blocked";
      toast({
        tone: isFailure ? "danger" : "info",
        title: text(`reason.${reason}`),
        description: isFailure ? output.slice(0, 400) : undefined,
        action: isFailure
          ? {
              label: i18n.t("components:showDetails"),
              onSelect: () => useUi.getState().set({ activityOpen: true }),
            }
          : undefined,
      });
    }
  } else {
    toast({
      tone: "success",
      title:
        outcome.type === "readyToCommit" ? text("done.readyToCommit") : text(`done.completed.${situation}`),
      onUndo: wasSkipped ? () => void undoOperation(repoId) : undefined,
    });
  }
  if ("autostashConflict" in result && result.autostashConflict) {
    toast({
      tone: "danger",
      title: text("autostash.title"),
      description: text("autostash.help"),
      duration: Number.POSITIVE_INFINITY,
    });
  }
}

/* ------------------------------------------------------------------- stash */

/**
 * The restore point taken before the stash was applied, if everything done since is the resolution of its
 * conflicts. Otherwise going back would also undo something else.
 */
export function findStashPoint(points: readonly RestorePoint[]): RestorePoint | null {
  const isResolution = (point: RestorePoint | undefined): boolean =>
    point !== undefined &&
    (point.operation.startsWith("conflict") ||
      (point.reverts !== null && isResolution(points.find(({ id }) => id === point.reverts))));
  const found = points.find((point) => !isResolution(point));
  return found?.operation === "stashApply" || found?.operation === "stashPop" ? found : null;
}

/** Puts the files back as they were before the stash was applied. The stash itself is still there. */
export async function takeBackStash(repoId: RepoId): Promise<void> {
  const done = await runOperation({
    repoId,
    title: text("run.abort"),
    run: async (opId) => {
      const point = findStashPoint(await listRestorePoints(repoId));
      if (!point) return "none" as const;
      await restorePoint(repoId, point.id, opId);
      return "done" as const;
    },
    refresh: everything,
  });
  if (done === "done") toast({ tone: "success", title: text("done.aborted.stash") });
  if (done === "none") {
    toast({ tone: "danger", title: text("stashBack.title"), description: text("stashBack.help") });
  }
}
