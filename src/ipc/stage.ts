import { create } from "zustand";
import type { FileChange } from "@/bindings/FileChange";
import type { FileStatus } from "@/bindings/FileStatus";
import type { PartialChange } from "@/bindings/PartialChange";
import type { RepoPath } from "@/bindings/RepoPath";
import { call } from "./client";
import { queryClient, repoKey, useRepoQuery } from "./queries";
import { useStatus } from "./status";
import type { RepoId } from "./types";

/* ----------------------------------------------------------------- commands */

export const stagePaths = (repoId: RepoId, paths: RepoPath[], opId?: string) =>
  call<void>("stage_paths", { repoId, paths, opId });
/** Everything, new and deleted files included. It also marks conflicts as resolved. */
export const stageAll = (repoId: RepoId, opId?: string) => call<void>("stage_all", { repoId, opId });
/** Fails with `staleDiff` if the file changed since the difference was read, as the two below. */
export const stageLines = (repoId: RepoId, change: PartialChange) =>
  call<void>("stage_lines", { repoId, change });
export const unstagePaths = (repoId: RepoId, paths: RepoPath[], opId?: string) =>
  call<void>("unstage_paths", { repoId, paths, opId });
export const unstageAll = (repoId: RepoId, opId?: string) => call<void>("unstage_all", { repoId, opId });
export const unstageLines = (repoId: RepoId, change: PartialChange) =>
  call<void>("unstage_lines", { repoId, change });
/** Back to the index, or to the last commit if `staged`. Deletes untracked files. Can be undone. */
export const discardPaths = (repoId: RepoId, paths: RepoPath[], staged: boolean, opId?: string) =>
  call<void>("discard_paths", { repoId, paths, staged, opId });
/** Can be undone. */
export const discardLines = (repoId: RepoId, change: PartialChange) =>
  call<void>("discard_lines", { repoId, change });

/* ------------------------------------------------------------ what it does */

export type MoveKind = "stage" | "unstage" | "discard" | "discardStaged";

const mergeKinds = (file: FileStatus): FileStatus["staged"] => {
  const { staged, unstaged } = file;
  if (unstaged === null) return staged;
  if (staged === null) return unstaged;
  if (unstaged === "deleted") return staged === "added" ? null : "deleted";
  if (staged === "deleted") return "modified";
  return staged;
};

function moveOne(file: FileStatus, kind: MoveKind): FileStatus[] {
  switch (kind) {
    case "stage": {
      if (file.kind === "conflicted") {
        return [{ ...file, kind: "tracked", conflict: null, staged: "modified", unstaged: null }];
      }
      if (file.kind === "untracked") return [{ ...file, kind: "tracked", staged: "added" }];
      const staged = mergeKinds(file);
      return staged === null ? [] : [{ ...file, staged, unstaged: null }];
    }
    case "unstage": {
      if (file.staged === null) return [file];
      const base: FileStatus = { ...file, staged: null, originalPath: null };
      const isNew = file.staged === "added" || file.staged === "renamed" || file.staged === "copied";
      const own: FileStatus[] = !isNew
        ? [{ ...base, unstaged: file.unstaged ?? file.staged }]
        : file.unstaged === "deleted"
          ? []
          : [{ ...base, kind: "untracked", unstaged: null }];
      if (file.staged !== "renamed" || file.originalPath === null) return own;
      return [{ ...base, path: file.originalPath, unstaged: "deleted" }, ...own];
    }
    case "discard":
      if (file.kind === "conflicted") return [file];
      return file.staged === null ? [] : [{ ...file, unstaged: null }];
    case "discardStaged":
      return file.kind === "conflicted" ? [file] : [];
  }
}

/** What the status becomes, to show it before git has answered. The real one replaces it. */
export function predictMove(
  files: readonly FileStatus[],
  kind: MoveKind,
  paths: ReadonlySet<RepoPath>,
): FileStatus[] {
  return files.flatMap((file) => (paths.has(file.path) ? moveOne(file, kind) : [file]));
}

interface PendingMove {
  id: number;
  repoId: RepoId;
  kind: MoveKind;
  paths: ReadonlySet<RepoPath>;
}

const usePendingMoves = create<{ moves: PendingMove[] }>(() => ({ moves: [] }));
let nextMove = 1;

/**
 * Shows the result of a move at once, until git has made it and the status has been read again. It refreshes
 * the scope "status" itself.
 */
export async function whileMoving<T>(
  repoId: RepoId,
  kind: MoveKind,
  paths: readonly RepoPath[],
  run: () => Promise<T>,
): Promise<T> {
  const move: PendingMove = { id: nextMove++, repoId, kind, paths: new Set(paths) };
  usePendingMoves.setState(({ moves }) => ({ moves: [...moves, move] }));
  try {
    return await run();
  } finally {
    void queryClient.invalidateQueries({ queryKey: [repoId, "status"] });
    // Joins the reading that has just started: only the list has to be there before the prediction goes.
    const entries = { queryKey: repoKey(repoId, "status", "entries"), exact: true };
    await queryClient.refetchQueries(entries, { cancelRefetch: false });
    usePendingMoves.setState(({ moves }) => ({ moves: moves.filter((item) => item !== move) }));
  }
}

const cache = new WeakMap<readonly FileStatus[], { moves: readonly PendingMove[]; files: FileStatus[] }>();

/** The changed files, as they will be once the moves in progress are done. */
export function useChangedFiles(repoId: RepoId) {
  const query = useStatus(repoId);
  const all = usePendingMoves((state) => state.moves);
  const files = query.data?.files;
  if (!files || all.length === 0) return { ...query, files };
  let known = cache.get(files);
  if (known?.moves !== all) {
    const predicted = all
      .filter((move) => move.repoId === repoId)
      .reduce<FileStatus[]>((now, { kind, paths }) => predictMove(now, kind, paths), files);
    known = { moves: all, files: predicted };
    cache.set(files, known);
  }
  return { ...query, files: known.files };
}

/* ------------------------------------------------------------------- counts */

/** Lines and modes of each changed file. Untracked files are not in it. */
export const getChangeDetails = (repoId: RepoId, target: "staged" | "unstaged") =>
  call<FileChange[]>("diff_files", { repoId, target: { type: target } });

export const useChangeDetails = (repoId: RepoId, target: "staged" | "unstaged", enabled: boolean) =>
  useRepoQuery(repoId, "status", ["details", target], () => getChangeDetails(repoId, target), { enabled });
