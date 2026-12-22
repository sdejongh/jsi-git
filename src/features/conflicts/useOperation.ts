import { useEffect, useMemo } from "react";
import type { ConflictedFile } from "@/bindings/ConflictedFile";
import type { RebaseState } from "@/bindings/RebaseState";
import { useBranches } from "@/ipc/branch";
import { useConflict, useConflicts, useOperationsInProgress, useRebaseState } from "@/ipc/conflict";
import { useCommit } from "@/ipc/history";
import { useRepository } from "@/ipc/repo";
import type { RepoId } from "@/ipc/types";
import { isThreeWay } from "./model/regions";
import { describeOperation, type OperationInfo, progressOf } from "./model/sides";
import { stepOf, useSeenConflicts } from "./store";

export interface OperationView {
  info: OperationInfo;
  /** Undefined while loading. */
  files: ConflictedFile[] | undefined;
  rebase: RebaseState | null;
  progress: { step: number; total: number } | null;
  /** Identifies this stop of the operation. */
  step: string;
  /** The message of the commit being applied, first line only. */
  subject: string | null;
  isPending: boolean;
  error: unknown;
  retry: () => void;
}

/** Everything known about the operation in progress: what it is, its two sides, and its conflicts. */
export function useOperation(repoId: RepoId): OperationView {
  const repo = useRepository(repoId);
  const operations = useOperationsInProgress(repoId);
  const conflicts = useConflicts(repoId);
  const { data: branches } = useBranches(repoId);
  const operation = operations.data?.find((item) => item.kind !== "bisect") ?? null;
  const isRebase = operation?.kind === "rebase";
  const { data: rebaseState } = useRebaseState(repoId, isRebase);
  const rebase = (isRebase && rebaseState) || null;

  // Messages of the commits that name a side.
  const applied = rebase?.commit ?? operation?.commits[0] ?? null;
  const isKnown = rebase?.commits.some(({ commit }) => commit.oid === applied) ?? false;
  const { data: appliedCommit } = useCommit(repoId, isKnown ? null : applied);
  const { data: ontoCommit } = useCommit(repoId, rebase?.onto ?? null);

  // The names git wrote in a file, when nothing else tells what the other side is.
  const isNamedByBranch = branches?.some((branch) => branch.sha === operation?.commits[0]) ?? false;
  const labelled =
    operations.isPending || (operation && (operation.kind !== "merge" || isNamedByBranch))
      ? undefined
      : conflicts.data?.find((file) => file.kind === "bothModified" || file.kind === "bothAdded");
  const { data: sample } = useConflict(repoId, labelled?.path ?? null);

  const labels = useMemo(() => {
    if (!sample || !isThreeWay(sample.content)) return null;
    const region = sample.content.regions.find((item) => item.type === "conflict");
    return region ? { ours: region.oursLabel, theirs: region.theirsLabel } : null;
  }, [sample]);

  const files = conflicts.data;
  const step = stepOf(operation);
  const seen = useSeenConflicts((state) => state.repos[repoId]);
  const shownLabels = labels ?? (seen?.step === step ? seen.labels : null) ?? null;
  const isPending = operations.isPending || conflicts.isPending;
  useEffect(() => {
    if (!isPending && files) {
      useSeenConflicts.getState().remember(
        repoId,
        step,
        files.map((file) => file.path),
        labels,
      );
    }
  }, [repoId, isPending, files, step, labels]);

  const branch = repo?.branch ?? null;
  const headOid = repo?.headSha ?? null;
  const view = useMemo(() => {
    const subjects = new Map(rebase?.commits.map(({ commit }) => [commit.oid, commit.subject] as const));
    for (const commit of [appliedCommit, ontoCommit])
      if (commit) subjects.set(commit.commit.oid, commit.commit.subject);
    const subjectOf = (oid: string) => subjects.get(oid) ?? null;
    return {
      info: describeOperation({
        operation,
        rebase,
        branch,
        headOid,
        branches: (branches ?? []).map(({ name, sha, remote }) => ({
          name,
          oid: sha,
          isRemote: remote !== null,
        })),
        subjectOf,
        labels: shownLabels,
      }),
      progress: progressOf(operation, rebase),
      subject: applied ? subjectOf(applied) : null,
    };
  }, [operation, rebase, branch, headOid, branches, appliedCommit, ontoCommit, shownLabels, applied]);

  return {
    ...view,
    files,
    rebase,
    step,
    isPending,
    error: conflicts.error ?? operations.error,
    retry: () => {
      void operations.refetch();
      void conflicts.refetch();
    },
  };
}
