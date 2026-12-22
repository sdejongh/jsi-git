import type { UndoOutcome } from "@/bindings/UndoOutcome";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { LoggedCommand, OpInfo, RepoId, UndoHistory } from "./types";

/** Operations waiting or running. */
export const listOperations = () => call<OpInfo[]>("op_list");
/** Stops a running command started with this client-generated id. */
export const cancelOperation = (opId: string) => call<void>("op_cancel", { opId });

/** The git commands of this session, newest first. */
export const listCommands = () => call<LoggedCommand[]>("command_log_list");
export const clearCommands = () => call<void>("command_log_clear");

export const getUndoState = (repoId: RepoId) => call<UndoHistory>("undo_state", { repoId });
/** Answers "changedSince" when that would lose something newer. `force` goes on anyway. */
export const undoLast = (repoId: RepoId, force: boolean, opId: string) =>
  call<UndoOutcome>("undo_undo", { repoId, force, opId });
export const redoLast = (repoId: RepoId, force: boolean, opId: string) =>
  call<UndoOutcome>("undo_redo", { repoId, force, opId });

export const useUndoState = (repoId: RepoId) =>
  useRepoQuery(repoId, "refs", ["undo"], () => getUndoState(repoId));
