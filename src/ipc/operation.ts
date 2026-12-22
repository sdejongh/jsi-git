import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { RepoId, UndoState } from "./types";

/** Continue, skip or abort the merge, rebase, cherry-pick, revert, bisect or am in progress. */
export const continueOperation = (repoId: RepoId) => call<void>("operation_continue", { repoId });
export const skipOperation = (repoId: RepoId) => call<void>("operation_skip", { repoId });
export const abortOperation = (repoId: RepoId) => call<void>("operation_abort", { repoId });

/** Stops a running command started with this client-generated id. */
export const cancelOperation = (opId: string) => call<void>("op_cancel", { opId });

export const getUndoState = (repoId: RepoId) => call<UndoState>("undo_state", { repoId });
/** `force` skips the check that refs did not move since the restore point. */
export const undoLast = (repoId: RepoId, force = false) => call<void>("undo_undo", { repoId, force });
export const redoLast = (repoId: RepoId, force = false) => call<void>("undo_redo", { repoId, force });

export const useUndoState = (repoId: RepoId) =>
  useRepoQuery(repoId, "refs", ["undo"], () => getUndoState(repoId));
