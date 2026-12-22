/** Making several commits of the one where a rebase stopped. */
import i18n from "i18next";
import { create } from "zustand";
import type { CommitDetail } from "@/bindings/CommitDetail";
import type { RebaseState } from "@/bindings/RebaseState";
import { formatCommand } from "@/components";
import { runOperation } from "@/extensions";
import { createCommit } from "@/ipc/commit";
import { resetTo } from "@/ipc/reset";
import { stagePaths } from "@/ipc/stage";
import { getStatus } from "@/ipc/status";
import type { FileStatus, RepoId, Repository } from "@/ipc/types";
import { type RebaseRecord, useRebaseHistory } from "@/sequencer/rebases";
import { everything } from "@/sequencer/run";

export interface Split {
  /** The commit that is taken apart. */
  oid: string;
  parent: string;
  detail: CommitDetail;
  /** The step of the rebase where it happens: over when the rebase goes on. */
  step: number;
  /** The rebase itself: another one can stop at the same step. */
  rebase: RebaseRecord | undefined;
  /** Files that git did not follow before: they are not part of it. */
  others: string[];
}

export const useSplits = create<{ splits: Record<RepoId, Split> }>(() => ({ splits: {} }));

export const messageOf = ({ commit, body }: CommitDetail) =>
  body ? `${commit.subject}\n\n${body}` : commit.subject;

/** The split in progress, if the repository is still where it was left. */
export function currentSplit(split: Split | undefined, repo: Repository, state: RebaseState): Split | null {
  if (!split || state.reason !== "edit" || state.done.length !== split.step) return null;
  if (split.rebase !== useRebaseHistory.getState().last[repo.id]) return null;
  // Undone: the commit is whole again.
  return repo.headSha === split.oid ? null : split;
}

/** Files of the commit that no new one has yet. */
export const remainingFiles = (split: Split, files: readonly FileStatus[]): FileStatus[] =>
  files.filter(
    ({ kind, path }) => kind !== "ignored" && !(kind === "untracked" && split.others.includes(path)),
  );

/** Takes the commit back out of the branch. Its changes stay in the files. */
export async function startSplit(repoId: RepoId, state: RebaseState, detail: CommitDetail): Promise<void> {
  const { oid, parents } = detail.commit;
  const [parent] = parents;
  if (!parent) return;
  const { files } = await getStatus(repoId);
  const rebase = useRebaseHistory.getState().last[repoId];
  const others = files.filter(({ kind }) => kind === "untracked").map(({ path }) => path);
  await runOperation({
    repoId,
    title: i18n.t("rebase:split.starting"),
    command: formatCommand("reset", "--mixed", "HEAD~1"),
    run: async (opId) => {
      await resetTo(repoId, "mixed", parent, opId);
      useSplits.setState(({ splits }) => ({
        splits: { ...splits, [repoId]: { oid, parent, detail, step: state.done.length, rebase, others } },
      }));
    },
    success: i18n.t("rebase:split.started"),
    undoable: true,
    refresh: everything,
  });
}

/** Commits some files with the author and the date of the original. True when it worked. */
export async function commitPart(
  repoId: RepoId,
  { detail }: Split,
  files: readonly FileStatus[],
  message: string,
): Promise<boolean> {
  // Both names of a file that moved.
  const paths = files.flatMap(({ path, originalPath }) => (originalPath ? [originalPath, path] : [path]));
  const { name, email, time, utcOffset } = detail.commit.author;
  const result = await runOperation({
    repoId,
    title: i18n.t("rebase:split.committing"),
    command: formatCommand("commit", `--author=${name} <${email}>`, "--", ...paths),
    run: async (opId) => {
      // New files too, which a commit of paths does not take by itself.
      await stagePaths(repoId, paths);
      return createCommit(
        repoId,
        {
          message,
          content: { type: "paths", paths },
          author: { name, email },
          authorDate: { time, utcOffset },
        },
        opId,
      );
    },
    success: i18n.t("rebase:split.committed"),
    undoable: true,
    refresh: everything,
  });
  return result !== undefined;
}

/** The commit as it was, when nothing else was changed: the files are the same. */
export const joinAgain = (repoId: RepoId, { oid }: Split) =>
  runOperation({
    repoId,
    title: i18n.t("rebase:split.joining"),
    command: formatCommand("reset", "--mixed", oid.slice(0, 8)),
    run: (opId) => resetTo(repoId, "mixed", oid, opId),
    success: i18n.t("rebase:split.joined"),
    undoable: true,
    refresh: everything,
  });
