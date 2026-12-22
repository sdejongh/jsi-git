import { useQueries } from "@tanstack/react-query";
import type { OperationResult } from "@/bindings/OperationResult";
import type { RangeDiffEntry } from "@/bindings/RangeDiffEntry";
import type { RebaseOptions } from "@/bindings/RebaseOptions";
import type { RebasePlan } from "@/bindings/RebasePlan";
import type { RebaseStep } from "@/bindings/RebaseStep";
import type { RebaseTarget } from "@/bindings/RebaseTarget";
import type { RevisionRange } from "@/bindings/RevisionRange";
import { call } from "./client";
import { getDiffFiles, getLogPage } from "./history";
import { repoKey, useRepoQuery } from "./queries";
import type { RepoId } from "./types";

/* The state of a rebase, and continuing, skipping and aborting it, are in ./conflict. */

/** Rebases at once, without asking anything. One that stops is a result, not an error. */
export const runRebase = (repoId: RepoId, target: RebaseTarget, options: RebaseOptions, opId: string) =>
  call<OperationResult>("rebase_run", { repoId, target, options, opId });
/** The steps of an interactive rebase. Changes nothing. */
export const planRebase = (repoId: RepoId, target: RebaseTarget, options: RebaseOptions, opId: string) =>
  call<RebasePlan>("rebase_plan", { repoId, target, options, opId });
/** Runs the steps. `head` is that of the plan: fails with `staleDiff` if the branch moved since. */
export const startRebase = (
  repoId: RepoId,
  target: RebaseTarget,
  options: RebaseOptions,
  head: string,
  steps: RebaseStep[],
  opId: string,
) => call<OperationResult>("rebase_start", { repoId, target, options, head, steps, opId });
/** Replaces the steps that remain while a rebase is stopped. */
export const editTodo = (repoId: RepoId, steps: RebaseStep[]) =>
  call<void>("rebase_edit_todo", { repoId, steps });
/** Compares two versions of a series of commits. */
export const compareSeries = (repoId: RepoId, old: RevisionRange, now: RevisionRange, opId: string) =>
  call<RangeDiffEntry[]>("rebase_range_diff", { repoId, old, new: now, opId });

export const useSeriesComparison = (repoId: RepoId, old: RevisionRange, now: RevisionRange, enabled = true) =>
  useRepoQuery(
    repoId,
    "refs",
    ["rangeDiff", old, now],
    () => compareSeries(repoId, old, now, crypto.randomUUID()),
    { enabled },
  );

/**
 * The commits of a revision that no remote branch has, as far as `limit`. Changing the others means that
 * people who already have them must be told.
 */
export function useUnpublished(repoId: RepoId, revision: string | null, remotes: string[], limit: number) {
  return useRepoQuery(
    repoId,
    "refs",
    ["unpublished", revision, remotes, limit],
    async () => {
      const scope = { type: "revisions" as const, include: [revision as string], exclude: remotes };
      const page = await getLogPage(repoId, { scope }, null, limit);
      return page.rows.map(({ commit }) => commit.oid);
    },
    { enabled: revision !== null },
  );
}

/** The files changed by each of these commits. Undefined until all are read. */
export function useFilesOfCommits(
  repoId: RepoId,
  oids: readonly string[],
): ReadonlyMap<string, string[]> | undefined {
  return useQueries({
    queries: oids.map((oid) => ({
      queryKey: repoKey(repoId, "refs", "diffFiles", { type: "commit", revision: oid }),
      queryFn: () => getDiffFiles(repoId, { type: "commit", revision: oid }),
    })),
    combine: (results) => {
      if (oids.length === 0 || results.some(({ data }) => data === undefined)) return undefined;
      return new Map(
        results.map(({ data }, i) => [
          oids[i] as string,
          (data ?? []).flatMap(({ path, originalPath }) => (originalPath ? [path, originalPath] : [path])),
        ]),
      );
    },
  });
}
