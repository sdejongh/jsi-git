import type { AmOutcome } from "@/bindings/AmOutcome";
import type { ConflictDetail } from "@/bindings/ConflictDetail";
import type { ConflictedFile } from "@/bindings/ConflictedFile";
import type { ConflictSide } from "@/bindings/ConflictSide";
import type { ConflictStyle } from "@/bindings/ConflictStyle";
import type { ContinueOptions } from "@/bindings/ContinueOptions";
import type { MergeTools } from "@/bindings/MergeTools";
import type { Operation } from "@/bindings/Operation";
import type { OperationResult } from "@/bindings/OperationResult";
import type { PreparedMessage } from "@/bindings/PreparedMessage";
import type { RebaseState } from "@/bindings/RebaseState";
import type { RegionChoice } from "@/bindings/RegionChoice";
import type { RepoPath } from "@/bindings/RepoPath";
import type { RerereStatus } from "@/bindings/RerereStatus";
import type { UndoEntry } from "@/bindings/UndoEntry";
import type { UndoHistory } from "@/bindings/UndoHistory";
import type { UndoOutcome } from "@/bindings/UndoOutcome";
import { call } from "./client";
import { GitError } from "./errors";
import { useRepoQuery } from "./queries";
import type { RepoId } from "./types";

/* --------------------------------------------------------- files in conflict */

export const listConflicts = (repoId: RepoId) => call<ConflictedFile[]>("conflict_list", { repoId });
export const readConflict = (repoId: RepoId, path: RepoPath) =>
  call<ConflictDetail>("conflict_read", { repoId, path });

/** The content of one version, for previews. Null if the file does not exist on that side. */
export async function readConflictVersion(
  repoId: RepoId,
  path: RepoPath,
  side: ConflictSide,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const bytes = await call<number[] | null>("conflict_read_version", { repoId, path, side });
  return bytes === null ? null : new Uint8Array(bytes);
}

/** Takes one version entirely. If the file does not exist on that side, it is deleted. */
export const resolveWithSide = (repoId: RepoId, paths: RepoPath[], side: ConflictSide, opId?: string) =>
  call<void>("conflict_resolve_with_side", { repoId, paths, side, opId });
/** One choice for each conflict of the file, in order. Returns how many remain; at 0 it is resolved. */
export const resolveRegions = (
  repoId: RepoId,
  path: RepoPath,
  fingerprint: string,
  choices: RegionChoice[],
  opId?: string,
) => call<number>("conflict_resolve_regions", { repoId, path, fingerprint, choices, opId });
/** Replaces the whole file. With `resolved` false, it is saved and stays in conflict. */
export const resolveWithText = (
  repoId: RepoId,
  path: RepoPath,
  fingerprint: string,
  text: string,
  resolved: boolean,
  opId?: string,
) => call<void>("conflict_resolve_with_text", { repoId, path, fingerprint, text, resolved, opId });
/** Accepts the files as they are on disk. Fails with `unmergedFiles` if conflict markers remain. */
export const markResolved = (repoId: RepoId, paths: RepoPath[], allowMarkers: boolean, opId?: string) =>
  call<void>("conflict_mark_resolved", { repoId, paths, allowMarkers, opId });
/** Puts files back as the operation left them, even once resolved. */
export const restoreConflict = (
  repoId: RepoId,
  paths: RepoPath[],
  style: ConflictStyle | null = null,
  opId?: string,
) => call<void>("conflict_restore", { repoId, paths, style, opId });

/* ----------------------------------------------- external tools and rerere */

export const listMergeTools = (repoId: RepoId) => call<MergeTools>("conflict_merge_tools", { repoId });
/** Lasts until the tool is closed; cancel it with `opId`. Returns whether the conflict is resolved. */
export const runMergeTool = (repoId: RepoId, path: RepoPath, tool: string | null, opId: string) =>
  call<boolean>("conflict_run_merge_tool", { repoId, path, tool, opId });
export const getRerereStatus = (repoId: RepoId) => call<RerereStatus>("conflict_rerere_status", { repoId });
export const setRerereEnabled = (repoId: RepoId, enabled: boolean, autoUpdate: boolean) =>
  call<void>("conflict_set_rerere_enabled", { repoId, enabled, autoUpdate });
export const forgetResolutions = (repoId: RepoId, paths: RepoPath[]) =>
  call<void>("conflict_forget_resolutions", { repoId, paths });

/* ------------------------------------------------- operations in progress */

/** The one to finish first comes first. */
export const listOperations = (repoId: RepoId) => call<Operation[]>("operation_list", { repoId });
export const getRebaseState = (repoId: RepoId) => call<RebaseState | null>("rebase_state", { repoId });
/** The message git prepared for the commit that ends a merge, cherry-pick or revert. */
export const getPreparedMessage = (repoId: RepoId) =>
  call<PreparedMessage | null>("commit_prepared_message", { repoId });

export const continueMerge = (repoId: RepoId, options: ContinueOptions, opId: string) =>
  call<OperationResult>("merge_continue", { repoId, options, opId });
export const continueRebase = (repoId: RepoId, options: ContinueOptions, opId: string) =>
  call<OperationResult>("rebase_continue", { repoId, options, opId });
/** Cherry-pick or revert, whichever is in progress. */
export const continuePick = (repoId: RepoId, options: ContinueOptions, opId: string) =>
  call<OperationResult>("pick_continue", { repoId, options, opId });
export const continueAm = (repoId: RepoId, opId: string) => call<AmOutcome>("am_continue", { repoId, opId });

export const skipRebase = (repoId: RepoId, opId: string) =>
  call<OperationResult>("rebase_skip", { repoId, opId });
export const skipPick = (repoId: RepoId, opId: string) =>
  call<OperationResult>("pick_skip", { repoId, opId });
export const skipAm = (repoId: RepoId, opId: string) => call<AmOutcome>("am_skip", { repoId, opId });

type OperationDomain = "merge" | "rebase" | "pick" | "am";
type Leave = Record<OperationDomain, (repoId: RepoId, opId: string) => Promise<void>>;
const abort: Leave = {
  merge: (repoId, opId) => call<void>("merge_abort", { repoId, opId }),
  rebase: (repoId, opId) => call<void>("rebase_abort", { repoId, opId }),
  pick: (repoId, opId) => call<void>("pick_abort", { repoId, opId }),
  am: (repoId, opId) => call<void>("am_abort", { repoId, opId }),
};
const quit: Leave = {
  merge: (repoId, opId) => call<void>("merge_quit", { repoId, opId }),
  rebase: (repoId, opId) => call<void>("rebase_quit", { repoId, opId }),
  pick: (repoId, opId) => call<void>("pick_quit", { repoId, opId }),
  am: (repoId, opId) => call<void>("am_quit", { repoId, opId }),
};
/** Goes back to the state before the operation. */
export const abortInProgress = (repoId: RepoId, domain: OperationDomain, opId: string) =>
  abort[domain](repoId, opId);
/** Forgets the operation and leaves everything as it is now. */
export const quitInProgress = (repoId: RepoId, domain: OperationDomain, opId: string) =>
  quit[domain](repoId, opId);

/** The part of a restore point that is used here. */
export type RestorePoint = Pick<UndoEntry, "id" | "operation" | "reverts">;
/** Newest first. */
export const listRestorePoints = async (repoId: RepoId): Promise<RestorePoint[]> =>
  (await call<UndoHistory>("undo_state", { repoId })).entries;
export const restorePoint = (repoId: RepoId, undoId: string, opId: string) =>
  call<UndoOutcome>("undo_restore", { repoId, undoId, force: true, opId });

/* ------------------------------------------------------------------ queries */

export const useConflicts = (repoId: RepoId, enabled = true) =>
  useRepoQuery(repoId, "status", ["conflicts"], () => listConflicts(repoId), { enabled });
export const useConflict = (repoId: RepoId, path: RepoPath | null) =>
  useRepoQuery(repoId, "status", ["conflict", path], () => readConflict(repoId, path as string), {
    enabled: path !== null,
  });
export const useOperationsInProgress = (repoId: RepoId) =>
  useRepoQuery(repoId, "operation", ["list"], () => listOperations(repoId));
export const useRebaseState = (repoId: RepoId, enabled: boolean) =>
  useRepoQuery(repoId, "operation", ["rebase"], () => getRebaseState(repoId), { enabled });
export const useRerereStatus = (repoId: RepoId) =>
  useRepoQuery(repoId, "status", ["rerere"], () => getRerereStatus(repoId));
export const useMergeTools = (repoId: RepoId) =>
  useRepoQuery(repoId, "config", ["merge-tools"], () => listMergeTools(repoId));

/** Whether an error has this kind, in the spelling of git-core or in the older one of the interface. */
export function isErrorKind(error: unknown, kind: string): boolean {
  return error instanceof GitError && error.kind.toLowerCase() === kind.toLowerCase();
}
