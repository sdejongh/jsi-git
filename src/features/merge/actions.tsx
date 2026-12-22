import i18n from "i18next";
import type { MergeOptions } from "@/bindings/MergeOptions";
import type { OperationResult } from "@/bindings/OperationResult";
import type { RebaseOptions } from "@/bindings/RebaseOptions";
import { chooseAction, formatCommand, openDialog, toast } from "@/components";
import { navigate, runOperation, showConflicts, switchTo, undoOperation } from "@/extensions";
import { listBranches } from "@/ipc/branch";
import { runMerge, runRebase } from "@/ipc/merge";
import { getRepositories } from "@/ipc/repo";
import type { Branch, RepoId } from "@/ipc/types";
import { MergeDialog } from "./MergeDialog";
import { mergeCommand } from "./model";
import { RebaseDialog } from "./RebaseDialog";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`merge:${key}`, values);

/** For the text of menus: the branch that receives a merge. */
export const currentName = (repoId: RepoId): string =>
  getRepositories().find((repo) => repo.id === repoId)?.branch ?? "HEAD";

export const openMerge = (repoId: RepoId, sources: readonly string[] = []) =>
  openDialog(<MergeDialog repoId={repoId} sources={sources} />);
export const openRebase = (repoId: RepoId, onto?: string) =>
  openDialog(<RebaseDialog repoId={repoId} onto={onto} />);

/** Resolves with whether the branch is now the current one. */
async function goTo(repoId: RepoId, name: string): Promise<boolean> {
  const isThere = async () => (await listBranches(repoId)).local.some((it) => it.isHead && it.name === name);
  if (await isThere()) return true;
  await switchTo(repoId, { type: "branch", name }, name);
  return isThere();
}

/** Git merges into the current branch only: another one has to be checked out first. */
export async function mergeInto(repoId: RepoId, sources: readonly string[], target: Branch): Promise<void> {
  if (await goTo(repoId, target.name)) await openMerge(repoId, sources);
}

/** Replays the commits of `source` on top of another branch. */
export async function rebaseOnto(repoId: RepoId, source: Branch, onto: string): Promise<void> {
  if (await goTo(repoId, source.name)) await openRebase(repoId, onto);
}

type Kind = "merge" | "rebase";

/** Says how a merge or a rebase ended, and shows what to do next. */
function report(repoId: RepoId, kind: Kind, names: string, { outcome, autostashConflict }: OperationResult) {
  const into = currentName(repoId);
  const undo = { onUndo: () => void undoOperation(repoId), untilPushed: repoId };
  if (outcome.type === "upToDate") {
    toast({ title: text(`${kind}.upToDate`, { names, into }) });
    return;
  }
  if (outcome.type === "stopped") {
    const { reason, conflicts } = outcome;
    const isConflict = reason === "conflicts";
    toast({
      tone: isConflict ? "info" : "danger",
      title: isConflict
        ? text("result.conflicts", { count: conflicts.length })
        : text(`${kind}.stopped`, { names }),
      description: isConflict
        ? text("result.conflictsHelp")
        : text(reason === "commitRefused" ? "result.refused" : "result.stopped"),
      ...undo,
    });
    if (isConflict) showConflicts(repoId);
    return;
  }
  if (autostashConflict) {
    toast({
      tone: "danger",
      title: text("result.autostash"),
      description: text("result.autostashHelp"),
      ...undo,
    });
    showConflicts(repoId);
    return;
  }
  if (outcome.type === "readyToCommit") {
    toast({
      tone: "success",
      title: text("result.ready", { names }),
      description: text("result.readyHelp"),
      ...undo,
    });
    navigate("changes", {}, repoId);
    return;
  }
  toast({ tone: "success", title: text(`${kind}.done`, { names, into }), ...undo });
}

interface Run {
  repoId: RepoId;
  title: string;
  command: string;
  run: (opId: string) => Promise<OperationResult>;
}

/** Runs it, and offers to set the local changes aside when they are in the way. */
async function attempt({ repoId, ...operation }: Run, retry: (() => Promise<void>) | null) {
  let blocked = false;
  const result = await runOperation({
    repoId,
    ...operation,
    refresh: ["status", "refs", "stash", "operation"],
    onError: ({ kind }) => {
      blocked = kind === "dirtyWorktree" && retry !== null;
      return blocked;
    },
  });
  if (!blocked || !retry) return result;
  const choice = await chooseAction({
    title: text("dirty.title"),
    description: text("dirty.help"),
    choices: [{ value: "autostash", label: text("dirty.autostash"), help: text("dirty.autostashHelp") }],
  });
  if (choice) await retry();
  return undefined;
}

export async function merge(
  repoId: RepoId,
  sources: readonly { name: string; revision: string }[],
  options: MergeOptions,
): Promise<void> {
  const names = sources.map((source) => source.name);
  const revisions = sources.map((source) => source.revision);
  const retry = () => merge(repoId, sources, { ...options, autostash: true });
  const result = await attempt(
    {
      repoId,
      title: text("merge.running", { names: names.join(", ") }),
      command: mergeCommand(names, options),
      run: (opId) => runMerge(repoId, opId, revisions, options),
    },
    options.autostash ? null : retry,
  );
  if (result) report(repoId, "merge", names.join(", "), result);
}

export const rebaseCommand = (onto: string, options: RebaseOptions) =>
  formatCommand(
    "rebase",
    options.autostash && "--autostash",
    options.rebaseMerges && "--rebase-merges",
    options.updateRefs && "--update-refs",
    onto,
  );

export async function rebase(
  repoId: RepoId,
  onto: { name: string; revision: string },
  options: RebaseOptions,
): Promise<void> {
  const retry = () => rebase(repoId, onto, { ...options, autostash: true });
  const result = await attempt(
    {
      repoId,
      title: text("rebase.running", { names: onto.name }),
      command: rebaseCommand(onto.name, options),
      run: (opId) => runRebase(repoId, opId, { upstream: onto.revision }, options),
    },
    options.autostash ? null : retry,
  );
  if (result) report(repoId, "rebase", onto.name, result);
}
