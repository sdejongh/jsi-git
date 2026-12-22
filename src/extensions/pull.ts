import i18n from "i18next";
import type { PullMode } from "@/bindings/PullMode";
import type { PullOptions } from "@/bindings/PullOptions";
import type { PullResult } from "@/bindings/PullResult";
import { chooseAction } from "@/components/ChoiceDialog";
import { formatCommand } from "@/components/CommandPreview";
import { toast } from "@/components/Toast";
import { compareRevisions } from "@/ipc/history";
import { pullBranch } from "@/ipc/remote";
import type { ErrorKind, Repository } from "@/ipc/types";
import { runOperation, showConflicts } from "./actions";
import { undoOperation } from "./undo";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`shell:sync.${key}`, values);

const pullFlags: Record<PullMode, string> = {
  merge: "--no-rebase",
  mergeCommit: "--no-ff",
  fastForwardOnly: "--ff-only",
  rebase: "--rebase",
  rebaseMerges: "--rebase=merges",
};

/** The command of a pull, as someone would type it. */
export function pullCommand(options: PullOptions): string {
  const { mode, recurseSubmodules } = options;
  return formatCommand(
    "pull",
    mode && pullFlags[mode],
    options.autostash && "--autostash",
    options.prune && "--prune",
    options.tags !== undefined && (options.tags ? "--tags" : "--no-tags"),
    recurseSubmodules &&
      `--recurse-submodules=${recurseSubmodules === "onDemand" ? "on-demand" : recurseSubmodules}`,
    options.remote,
    options.branch,
  );
}

/** Both sides have new commits, and git is not configured to choose. */
function chooseMode(repo: Repository, upstream: string | null) {
  const { branch: name } = repo;
  return chooseAction<PullMode>({
    title: text("diverged.title", { name }),
    description: text("diverged.help", { ahead: repo.ahead, behind: repo.behind }),
    choices: [
      { value: "merge", label: text("diverged.merge"), help: text("diverged.mergeHelp") },
      { value: "rebase", label: text("diverged.rebase"), help: text("diverged.rebaseHelp", { upstream }) },
    ],
  });
}

/** How many commits of the other side came in, or null when it cannot be told. */
async function countPulled(repoId: string, { outcome, oldOid, newOid }: PullResult): Promise<number | null> {
  // After a rebase, the commits of the user are new too.
  if (!oldOid || !newOid || outcome.type === "rebased") return null;
  try {
    const { rightTotal } = await compareRevisions(repoId, oldOid, newOid);
    return (outcome.type === "merged" ? rightTotal - 1 : rightTotal) || null;
  } catch {
    return null;
  }
}

/** Resolves with whether the branch now has the commits of the remote. */
export async function runPull(repo: Repository, options: PullOptions = {}): Promise<boolean> {
  let refused: ErrorKind | undefined;
  const result = await runOperation({
    repoId: repo.id,
    title: text("pulling", { name: repo.branch }),
    command: pullCommand(options),
    run: (opId) => pullBranch(repo.id, opId, options),
    refresh: ["status", "refs", "stash", "operation"],
    onError: ({ kind }) => {
      const canAsk =
        (kind === "divergentBranches" && options.mode === undefined) ||
        (kind === "dirtyWorktree" && !options.autostash);
      if (canAsk) refused = kind;
      return canAsk;
    },
  });
  if (refused === "divergentBranches") {
    const mode = await chooseMode(
      repo,
      options.branch ? `${options.remote}/${options.branch}` : repo.upstream,
    );
    return mode ? runPull(repo, { ...options, mode }) : false;
  }
  if (refused === "dirtyWorktree") {
    const choice = await chooseAction({
      title: text("dirty.title"),
      description: text("dirty.help"),
      choices: [{ value: "autostash", label: text("dirty.autostash"), help: text("dirty.autostashHelp") }],
    });
    return choice ? runPull(repo, { ...options, autostash: true }) : false;
  }
  if (!result) return false;
  const { outcome, autostashConflicts } = result;
  const onUndo = () => void undoOperation(repo.id);
  if (outcome.type === "conflicts" || autostashConflicts.length > 0) {
    const files = outcome.type === "conflicts" ? outcome.files : autostashConflicts;
    toast({
      tone: "danger",
      title: text("conflicts", { count: files.length }),
      description: text(outcome.type === "conflicts" ? "conflictsHelp" : "autostashConflicts"),
      onUndo,
    });
    showConflicts(repo.id);
    return false;
  }
  if (outcome.type === "upToDate") {
    toast({ tone: "success", title: text("nothingToPull") });
  } else {
    const count = await countPulled(repo.id, result);
    toast({
      tone: "success",
      title: count === null ? text("pulledSome") : text("pulled", { count }),
      description: outcome.type === "fastForwarded" ? undefined : text(outcome.type),
      onUndo,
    });
  }
  return true;
}
