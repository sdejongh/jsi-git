import { useQuery } from "@tanstack/react-query";
import type { AddWorktreeOptions } from "@/bindings/AddWorktreeOptions";
import type { RemoveWorktreeOptions } from "@/bindings/RemoveWorktreeOptions";
import type { Worktree } from "@/bindings/Worktree";
import type { WorktreeCheckout } from "@/bindings/WorktreeCheckout";
import type { WorktreeContent } from "@/bindings/WorktreeContent";
import { call } from "./client";
import { repoKey, useRepoQuery } from "./queries";
import type { RepoId } from "./types";

export const listWorktrees = (repoId: RepoId) => call<Worktree[]>("worktree_list", { repoId });
/** What removing it would delete: changes, new and ignored files, commits without a branch. */
export const getWorktreeContent = (repoId: RepoId, path: string) =>
  call<WorktreeContent>("worktree_content", { repoId, path });
export const addWorktree = (
  repoId: RepoId,
  opId: string,
  path: string,
  checkout: WorktreeCheckout,
  options: AddWorktreeOptions,
) => call<void>("worktree_add", { repoId, path, checkout, options, opId });
/** Deletes the folder. `confirmed` says that the user accepted to lose what is in it. */
export const removeWorktree = (
  repoId: RepoId,
  opId: string,
  path: string,
  options: RemoveWorktreeOptions,
  confirmed: boolean,
) => call<void>("worktree_remove", { repoId, path, options, confirmed, opId });
/** `force` moves a locked one. */
export const moveWorktree = (repoId: RepoId, opId: string, path: string, newPath: string, force: boolean) =>
  call<void>("worktree_move", { repoId, path, newPath, force, opId });
export const lockWorktree = (repoId: RepoId, path: string, reason: string | null) =>
  call<void>("worktree_lock", { repoId, path, reason });
export const unlockWorktree = (repoId: RepoId, path: string) =>
  call<void>("worktree_unlock", { repoId, path });
/** Forgets those whose folder is gone. Returns what git says about each. */
export const pruneWorktrees = (repoId: RepoId, dryRun: boolean, confirmed: boolean) =>
  call<string[]>("worktree_prune", { repoId, dryRun, confirmed });
/** Finds again worktrees that were moved by hand, from their new places. */
export const repairWorktrees = (repoId: RepoId, opId: string, paths: string[]) =>
  call<void>("worktree_repair", { repoId, paths, opId });

export const useWorktrees = (repoId: RepoId) =>
  useRepoQuery(repoId, "refs", ["worktrees"], () => listWorktrees(repoId));

/** Nothing watches the other folders: it is read again each time it is shown. */
export const useWorktreeContent = (repoId: RepoId, { path, isBare, prunableReason }: Worktree) =>
  useQuery({
    queryKey: repoKey(repoId, "status", "worktreeContent", path),
    queryFn: () => getWorktreeContent(repoId, path),
    enabled: !isBare && prunableReason === null,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
