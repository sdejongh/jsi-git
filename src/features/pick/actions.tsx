/** Applying commits on top of a branch, or their opposite. */
import i18n from "i18next";
import type { CherryPickOptions } from "@/bindings/CherryPickOptions";
import type { RevertOptions } from "@/bindings/RevertOptions";
import { formatCommand, openDialog } from "@/components";
import { type CommitTarget, switchToBranch } from "@/extensions";
import { guard } from "@/extensions/actions";
import { listBranches, toBranches } from "@/ipc/branch";
import { cherryPick, revertCommits } from "@/ipc/pick";
import { getRepository } from "@/ipc/repo";
import type { Branch, RepoId } from "@/ipc/types";
import { runOnHistory } from "@/sequencer/run";
import { PickDialog } from "./PickDialog";

export type Kind = "pick" | "revert";
/** The options of both: those of a cherry-pick contain those of a revert. */
export type Options = CherryPickOptions;

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`pick:${key}`, values);

export const isFree = (repoId: RepoId) => {
  const repo = getRepository(repoId);
  return repo !== null && repo.headSha !== null && repo.operation === null && repo.conflicts === 0;
};
export const hasMerge = (commits: readonly CommitTarget[]) =>
  commits.some(({ parents }) => parents.length > 1);

/** A cherry-pick applies the oldest first. A revert goes back from the newest. */
export const inOrder = (kind: Kind, commits: readonly CommitTarget[]) =>
  kind === "pick" ? commits.toReversed() : [...commits];

export function commandOf(kind: Kind, commits: readonly CommitTarget[], options: Options): string {
  const { mainline, noCommit, recordOrigin, signoff, empty, fastForward, strategy } = options;
  return formatCommand(
    kind === "pick" ? "cherry-pick" : "revert",
    mainline !== undefined && `--mainline=${mainline}`,
    noCommit && "--no-commit",
    recordOrigin && "-x",
    signoff && "--signoff",
    fastForward && "--ff",
    empty && empty !== "stop" && `--empty=${empty === "skip" ? "drop" : "keep"}`,
    strategy?.favor && `--strategy-option=${strategy.favor}`,
    ...inOrder(kind, commits).map(({ sha }) => sha.slice(0, 8)),
  );
}

/** Runs at once: it can be undone. */
export async function apply(
  repoId: RepoId,
  kind: Kind,
  commits: readonly CommitTarget[],
  options: Options = {},
): Promise<void> {
  const count = commits.length;
  const branch = getRepository(repoId)?.branch ?? "HEAD";
  const source = { type: "commits" as const, revisions: inOrder(kind, commits).map(({ sha }) => sha) };
  await runOnHistory({
    repoId,
    title: text(`${kind}.running`, { count }),
    command: commandOf(kind, commits, options),
    run: (opId) => {
      if (kind === "pick") return cherryPick(repoId, source, options, opId);
      const { recordOrigin: _, empty: __, fastForward: ___, ...own } = options;
      return revertCommits(repoId, source, own satisfies RevertOptions, opId);
    },
    done: text(`${kind}.done`, { count, branch }),
    readyToCommit: text(`${kind}.ready`, { count }),
    upToDate: text("nothing"),
  });
}

/** The same on another branch, which is switched to first. Local changes may prevent it. */
export async function applyOn(
  repoId: RepoId,
  kind: Kind,
  commits: readonly CommitTarget[],
  branch: Branch,
  options: Options = {},
): Promise<void> {
  if (!branch.current) {
    await switchToBranch(repoId, branch, toBranches(await listBranches(repoId)));
    const current = toBranches(await listBranches(repoId)).find((item) => item.current);
    if (current?.shortName !== branch.shortName) return;
  }
  await apply(repoId, kind, commits, options);
}

export interface Choice {
  branch: Branch | null;
  options: Options;
}

export async function askThenApply(
  repoId: RepoId,
  kind: Kind,
  commits: readonly CommitTarget[],
  branch?: Branch,
): Promise<void> {
  const choice = await openDialog<Choice>(
    <PickDialog repoId={repoId} kind={kind} commits={commits} initialBranch={branch} />,
  );
  if (!choice) return;
  await guard(repoId, () =>
    choice.branch
      ? applyOn(repoId, kind, commits, choice.branch, choice.options)
      : apply(repoId, kind, commits, choice.options),
  );
}

/** Merges need an answer first: which of their parents counts. */
export const applyOrAsk = (
  repoId: RepoId,
  kind: Kind,
  commits: readonly CommitTarget[],
  branch?: Branch,
): Promise<unknown> =>
  hasMerge(commits)
    ? askThenApply(repoId, kind, commits, branch)
    : guard(repoId, () => (branch ? applyOn(repoId, kind, commits, branch) : apply(repoId, kind, commits)));
