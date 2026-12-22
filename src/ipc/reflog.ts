import { useInfiniteQuery } from "@tanstack/react-query";
import type { ExpireOptions } from "@/bindings/ExpireOptions";
import type { LostCommit } from "@/bindings/LostCommit";
import type { ReflogEntry } from "@/bindings/ReflogEntry";
import type { UndoOutcome } from "@/bindings/UndoOutcome";
import type { UndoPreview } from "@/bindings/UndoPreview";
import { call } from "./client";
import { repoKey, useRepoQuery } from "./queries";
import type { RepoId } from "./types";

/** The past positions of a ref, HEAD with null. Newest first. */
export const getReflog = (repoId: RepoId, reference: string | null, skip: number, limit: number) =>
  call<ReflogEntry[]>("reflog_entries", { repoId, reference, skip, limit });
/** Reads every object of the repository: long on a large one. */
export const findLostCommits = (repoId: RepoId, limit: number, opId: string) =>
  call<LostCommit[]>("reflog_lost_commits", { repoId, limit, opId });
/** Creates a branch on a commit, without switching to it. */
export const recoverCommit = (repoId: RepoId, commit: string, branch: string) =>
  call<void>("reflog_recover", { repoId, commit, branch });
/** For good. Ask first: `confirmed` tells the backend that it was done. */
export const expireReflog = (repoId: RepoId, options: ExpireOptions, confirmed: boolean, opId: string) =>
  call<void>("reflog_expire", { repoId, options, confirmed, opId });
export const deleteReflogEntry = (
  repoId: RepoId,
  reference: string | null,
  index: number,
  confirmed: boolean,
) => call<void>("reflog_delete_entry", { repoId, reference, index, confirmed });

/** What going back to a restore point would change now. */
export const previewUndo = (repoId: RepoId, undoId: string) =>
  call<UndoPreview>("undo_preview", { repoId, undoId });
/** Reverts one operation, whatever was done since. Answers "changedSince" rather than losing something. */
export const revertOperation = (repoId: RepoId, undoId: string, force: boolean, opId: string) =>
  call<UndoOutcome>("undo_restore", { repoId, undoId, force, opId });

export const reflogPageSize = 200;

export const useReflog = (repoId: RepoId, reference: string | null) =>
  useInfiniteQuery({
    queryKey: repoKey(repoId, "refs", "reflog", reference),
    queryFn: ({ pageParam }) => getReflog(repoId, reference, pageParam, reflogPageSize),
    initialPageParam: 0,
    getNextPageParam: (page, pages) => (page.length < reflogPageSize ? null : pages.length * reflogPageSize),
  });
export const useUndoPreview = (repoId: RepoId, undoId: string | null) =>
  useRepoQuery(repoId, "refs", ["undoPreview", undoId], () => previewUndo(repoId, undoId as string), {
    enabled: undoId !== null,
  });
