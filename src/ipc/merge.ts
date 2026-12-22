import type { MergeOptions } from "@/bindings/MergeOptions";
import type { MergePreview } from "@/bindings/MergePreview";
import type { OperationResult } from "@/bindings/OperationResult";
import type { RebaseOptions } from "@/bindings/RebaseOptions";
import type { RebaseTarget } from "@/bindings/RebaseTarget";
import type { StrategyOptions } from "@/bindings/StrategyOptions";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { RepoId } from "./types";

/** Merges into the current branch. Stopping on conflicts is a result, not an error. */
export const runMerge = (repoId: RepoId, opId: string, revisions: string[], options: MergeOptions) =>
  call<OperationResult>("merge_run", { repoId, revisions, options, opId });
/** Computes the merge without touching the files, the index or any branch. */
export const previewMerge = (repoId: RepoId, revisions: string[], strategy: StrategyOptions) =>
  call<MergePreview>("merge_preview", { repoId, revisions, strategy });
/** The message git would write. */
export const getMergeMessage = (repoId: RepoId, revisions: string[]) =>
  call<string>("merge_default_message", { repoId, revisions });
/** Replays the commits of a branch on top of another one. */
export const runRebase = (repoId: RepoId, opId: string, target: RebaseTarget, options: RebaseOptions) =>
  call<OperationResult>("rebase_run", { repoId, target, options, opId });

/** The result depends on the branches, not on the files being edited. */
export const useMergePreview = (repoId: RepoId, revisions: string[], strategy: StrategyOptions) =>
  useRepoQuery(
    repoId,
    "refs",
    ["mergePreview", revisions, strategy],
    () => previewMerge(repoId, revisions, strategy),
    { enabled: revisions.length > 0 },
  );
export const useMergeMessage = (repoId: RepoId, revisions: string[], enabled: boolean) =>
  useRepoQuery(repoId, "refs", ["mergeMessage", revisions], () => getMergeMessage(repoId, revisions), {
    enabled: enabled && revisions.length > 0,
  });
