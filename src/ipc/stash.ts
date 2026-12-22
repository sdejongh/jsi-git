import type { RepoPath } from "@/bindings/RepoPath";
import type { StashApplyOutcome } from "@/bindings/StashApplyOutcome";
import type { StashDetail } from "@/bindings/StashDetail";
import type { StashPushOptions } from "@/bindings/StashPushOptions";
import type { StashRef } from "@/bindings/StashRef";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { RepoId, StashEntry } from "./types";

/** Null when there was nothing to put aside. */
export const pushStash = (repoId: RepoId, opId: string, options: StashPushOptions) =>
  call<StashRef | null>("stash_push", { repoId, options, opId });
export const showStash = (repoId: RepoId, stash: StashRef) =>
  call<StashDetail>("stash_show", { repoId, stash });
export const applyStash = (repoId: RepoId, opId: string, stash: StashRef, restoreIndex: boolean) =>
  call<StashApplyOutcome>("stash_apply", { repoId, stash, restoreIndex, opId });
/** Drops the stash once applied. After a conflict, git keeps it. */
export const popStash = (repoId: RepoId, opId: string, stash: StashRef, restoreIndex: boolean) =>
  call<StashApplyOutcome>("stash_pop", { repoId, stash, restoreIndex, opId });
/** Creates the branch where the stash was made, then applies the stash and drops it. */
export const branchFromStash = (repoId: RepoId, opId: string, stash: StashRef, name: string) =>
  call<StashApplyOutcome>("stash_branch", { repoId, stash, name, opId });
export const dropStash = (repoId: RepoId, stash: StashRef) => call<void>("stash_drop", { repoId, stash });
export const clearStashes = (repoId: RepoId) => call<StashEntry[]>("stash_clear", { repoId });
/** Git can only name a stash when storing it, so it moves to the top. */
export const renameStash = (repoId: RepoId, stash: StashRef, message: string) =>
  call<StashRef>("stash_rename", { repoId, stash, message });
/** Writes files as they are in a revision. */
export const restoreFrom = (repoId: RepoId, opId: string, source: string, paths: RepoPath[]) =>
  call<void>("restore_paths", { repoId, paths, options: { source, worktree: true }, opId });

export const useStash = (repoId: RepoId, stash: StashEntry) =>
  useRepoQuery(repoId, "stash", ["detail", stash.oid], () =>
    showStash(repoId, { index: stash.index, oid: stash.oid }),
  );
