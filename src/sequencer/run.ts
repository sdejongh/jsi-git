/** Running what applies commits one by one: rebase, cherry-pick and revert. They all end the same ways. */
import i18n from "i18next";
import type { OperationResult } from "@/bindings/OperationResult";
import type { RebaseOptions } from "@/bindings/RebaseOptions";
import type { RebaseTarget } from "@/bindings/RebaseTarget";
import type { StopReason } from "@/bindings/StopReason";
import { formatCommand, toast } from "@/components";
import { navigate, runOperation, showConflicts, undoOperation } from "@/extensions";
import type { GitError } from "@/ipc/errors";
import { startRebase } from "@/ipc/rebase";
import { getRepository } from "@/ipc/repo";
import type { RepoId, Scope } from "@/ipc/types";
import { useUi } from "@/stores/ui";
import { type Commits, type PlanItem, toSteps } from "./plan";
import { useRebaseHistory } from "./rebases";

export const everything: Scope[] = ["status", "refs", "stash", "operation"];

/** The view that shows a rebase in progress, and the plan of the next one. */
export const rebaseView = "rebase";

export interface HistoryRun {
  repoId: RepoId;
  /** In the present: "Rebasing feat/login". */
  title: string;
  command: string;
  run: (opId: string) => Promise<OperationResult>;
  /** Once it is over: "2 commits squashed". */
  done: string;
  /** With `--no-commit`: the changes wait in the staged files. */
  readyToCommit?: string;
  /** Nothing changed. */
  upToDate?: string;
  /** Return true for an error that is dealt with. */
  onError?: (error: GitError) => boolean;
}

/** Runs an operation, says how it ended with a way back, and leads to what it needs when it stops. */
export async function runOnHistory(options: HistoryRun): Promise<OperationResult | undefined> {
  const { repoId, title, command, run, onError } = options;
  const result = await runOperation({ repoId, title, command, run, onError, refresh: everything });
  if (!result) return undefined;
  const { outcome, output } = result;
  switch (outcome.type) {
    case "completed":
      succeeded(repoId, options.done);
      break;
    case "readyToCommit":
      succeeded(repoId, options.readyToCommit ?? options.done);
      navigate("changes", {}, repoId);
      break;
    case "upToDate":
      toast({ title: options.upToDate ?? i18n.t("sequencer:upToDate") });
      break;
    case "stopped":
      reportStop(repoId, outcome.reason, outcome.conflicts.length, output);
  }
  if (result.autostashConflict) {
    toast({
      tone: "danger",
      title: i18n.t("sequencer:autostash.title"),
      description: i18n.t("sequencer:autostash.help"),
      duration: Number.POSITIVE_INFINITY,
    });
  }
  return result;
}

const succeeded = (repoId: RepoId, title: string) =>
  toast({ tone: "success", title, onUndo: () => void undoOperation(repoId) });

/** The banner of the operation has the buttons to go on: this only says why it waits, and where to look. */
function reportStop(repoId: RepoId, reason: StopReason, count: number, output: string): void {
  const title = i18n.t(`sequencer:stopped.${reason}`);
  if (reason === "conflicts") {
    toast({ title, description: i18n.t("sequencer:stopped.conflictsHelp", { count }) });
    showConflicts(repoId);
    return;
  }
  const isFailure = reason === "commitRefused" || reason === "execFailed" || reason === "blocked";
  const isRebase = getRepository(repoId)?.operation?.kind === "rebase";
  if (isRebase || reason === "edit" || reason === "break") navigate(rebaseView, {}, repoId);
  toast({
    tone: isFailure ? "danger" : "info",
    title,
    description: isFailure ? output.slice(0, 400) : undefined,
    action: isFailure
      ? { label: i18n.t("components:showDetails"), onSelect: () => useUi.getState().showOperations() }
      : undefined,
  });
}

/* ----------------------------------------------------------------- rebase */

/** The command someone would type for a rebase with a list of steps, or without. */
export function rebaseCommand(target: RebaseTarget, options: RebaseOptions, isInteractive: boolean): string {
  const { onto, upstream, branch } = target;
  const onOff = (value: boolean | undefined, name: string) =>
    value === undefined ? null : `--${value ? "" : "no-"}${name}`;
  const short = (revision: string | undefined) =>
    revision?.replace(/^refs\/(heads|remotes)\//, "").replace(/^([0-9a-f]{8})[0-9a-f]{32,}/, "$1");
  return formatCommand(
    "rebase",
    isInteractive && "--interactive",
    onOff(options.autosquash, "autosquash"),
    onOff(options.autostash, "autostash"),
    onOff(options.updateRefs, "update-refs"),
    onOff(options.rebaseMerges, "rebase-merges"),
    options.empty && options.empty !== "skip" && `--empty=${options.empty}`,
    options.reapplyCherryPicks && "--reapply-cherry-picks",
    options.keepBase && "--keep-base",
    options.forkPoint && "--fork-point",
    options.force && "--force-rebase",
    options.signoff && "--signoff",
    options.committerDateIsAuthorDate && "--committer-date-is-author-date",
    options.resetAuthorDate && "--reset-author-date",
    options.noVerify && "--no-verify",
    ...(options.exec ?? []).map((command) => `--exec=${command}`),
    onto !== undefined && `--onto=${short(onto)}`,
    short(upstream) ?? "--root",
    branch,
  );
}

export interface PlanRun {
  repoId: RepoId;
  target: RebaseTarget;
  options: RebaseOptions;
  /** The tip when the plan was made. */
  head: string;
  /** What the commits are applied on, when it is known. */
  onto: string | null;
  items: readonly PlanItem[];
  commits: Commits;
  title: string;
  done: string;
  onError?: (error: GitError) => boolean;
}

/** Runs a plan. The commits of before can be compared with the new ones once it is over. */
export function runPlan(run: PlanRun): Promise<OperationResult | undefined> {
  const { repoId, target, options, head, onto, items, commits, title, done, onError } = run;
  useRebaseHistory.getState().begin(repoId, {
    branch: target.branch ?? getRepository(repoId)?.branch ?? null,
    before: head,
    from: target.upstream ?? null,
    onto: onto ?? target.onto ?? target.upstream ?? null,
  });
  return runOnHistory({
    repoId,
    title,
    command: rebaseCommand(target, options, true),
    run: (opId) => startRebase(repoId, target, options, head, toSteps(items, commits), opId),
    done,
    onError,
  });
}
