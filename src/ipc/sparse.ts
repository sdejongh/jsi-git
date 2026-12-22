import type { BackfillOptions } from "@/bindings/BackfillOptions";
import type { CloneExtent } from "@/bindings/CloneExtent";
import type { Deepen } from "@/bindings/Deepen";
import type { SparseFolder } from "@/bindings/SparseFolder";
import type { SparseOptions } from "@/bindings/SparseOptions";
import type { SparsePreview } from "@/bindings/SparsePreview";
import type { SparseState } from "@/bindings/SparseState";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { RepoId } from "./types";

export const getSparseState = (repoId: RepoId) => call<SparseState>("sparse_state", { repoId });
/** Every folder of the project, those left out included. */
export const listSparseFolders = (repoId: RepoId) => call<SparseFolder[]>("sparse_folders", { repoId });
export const previewSparse = (repoId: RepoId, entries: string[], options: SparseOptions) =>
  call<SparsePreview>("sparse_preview", { repoId, entries, options });
/** `confirmed` is needed when the preview lists ignored files: git deletes them. */
export const setSparse = (
  repoId: RepoId,
  opId: string,
  entries: string[],
  options: SparseOptions,
  confirmed: boolean,
) => call<void>("sparse_set", { repoId, entries, options, confirmed, opId });
/** Adds to what is chosen already. */
export const addSparse = (repoId: RepoId, opId: string, entries: string[], confirmed: boolean) =>
  call<void>("sparse_add", { repoId, entries, confirmed, opId });
/** Takes away again the files that a merge or a change brought back. Null keeps the kind of index. */
export const reapplySparse = (
  repoId: RepoId,
  opId: string,
  sparseIndex: boolean | null,
  confirmed: boolean,
) => call<void>("sparse_reapply", { repoId, sparseIndex, confirmed, opId });
export const disableSparse = (repoId: RepoId, opId: string) => call<void>("sparse_disable", { repoId, opId });
export const getCloneExtent = (repoId: RepoId) => call<CloneExtent>("sparse_clone_extent", { repoId });
/** Downloads the objects that a partial clone left on the server. */
export const backfill = (repoId: RepoId, opId: string, options: BackfillOptions) =>
  call<void>("sparse_backfill", { repoId, options, opId });
export const deepen = (repoId: RepoId, opId: string, remote: string | null, amount: Deepen) =>
  call<void>("sparse_deepen", { repoId, remote, amount, opId });

export const useSparseState = (repoId: RepoId) =>
  useRepoQuery(repoId, "config", ["sparse"], () => getSparseState(repoId));
export const useSparseFolders = (repoId: RepoId, enabled: boolean) =>
  useRepoQuery(repoId, "refs", ["sparseFolders"], () => listSparseFolders(repoId), { enabled });
export const useCloneExtent = (repoId: RepoId) =>
  useRepoQuery(repoId, "config", ["cloneExtent"], () => getCloneExtent(repoId));
