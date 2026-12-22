import type { ExpectedRef } from "@/bindings/ExpectedRef";
import type { IndexEntry } from "@/bindings/IndexEntry";
import type { InspectedRef } from "@/bindings/InspectedRef";
import type { ObjectDetail } from "@/bindings/ObjectDetail";
import type { RefFormat } from "@/bindings/RefFormat";
import type { RevisionEvaluation } from "@/bindings/RevisionEvaluation";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { RepoId } from "./types";

export const getObject = (repoId: RepoId, revision: string) =>
  call<ObjectDetail>("plumbing_object", { repoId, revision });
/** As git stores it, to edit it with `editObject`. Not for a tree, nor for what is not text. */
export const getObjectText = (repoId: RepoId, revision: string) =>
  call<string>("plumbing_object_text", { repoId, revision });
/** What an expression such as `HEAD~3` or `v1.0^{tree}` names. */
export const evaluateRevision = (repoId: RepoId, revision: string) =>
  call<RevisionEvaluation>("plumbing_evaluate", { repoId, revision });
/** Without patterns, all of them. */
export const inspectRefs = (repoId: RepoId, patterns: string[]) =>
  call<InspectedRef[]>("plumbing_refs", { repoId, patterns });
export const getIndexEntries = (repoId: RepoId, paths: string[]) =>
  call<IndexEntry[]>("plumbing_index_entries", { repoId, paths });
/** Can be undone, except for a symbolic ref, which needs `confirmed`. */
export const updateRef = (
  repoId: RepoId,
  name: string,
  target: string,
  expected: ExpectedRef,
  message: string | null,
  confirmed: boolean,
) => call<void>("plumbing_update_ref", { repoId, name, target, expected, message, confirmed });
/** Only if the ref is still at `expected`, unless null. */
export const deleteRef = (repoId: RepoId, name: string, expected: string | null, confirmed: boolean) =>
  call<void>("plumbing_delete_ref", { repoId, name, expected, confirmed });
/** The ref it points to, or null if it is not symbolic. */
export const getSymbolicRef = (repoId: RepoId, name: string) =>
  call<string | null>("plumbing_symbolic_ref", { repoId, name });
/** Only `HEAD` can be undone. */
export const setSymbolicRef = (repoId: RepoId, name: string, target: string, confirmed: boolean) =>
  call<void>("plumbing_set_symbolic_ref", { repoId, name, target, confirmed });
export const deleteSymbolicRef = (repoId: RepoId, name: string, confirmed: boolean) =>
  call<void>("plumbing_delete_symbolic_ref", { repoId, name, confirmed });
export const getRefFormat = (repoId: RepoId) => call<RefFormat>("plumbing_ref_format", { repoId });
/** Returns what git prints. With `dryRun`, only checks that it can be done. */
export const migrateRefFormat = (
  repoId: RepoId,
  format: RefFormat,
  dryRun: boolean,
  confirmed: boolean,
  opId: string,
) => call<string>("plumbing_migrate_ref_format", { repoId, format, dryRun, confirmed, opId });

export const useObject = (repoId: RepoId, revision: string) =>
  useRepoQuery(repoId, "refs", ["object", revision], () => getObject(repoId, revision));
export const useEvaluation = (repoId: RepoId, revision: string, enabled = true) =>
  useRepoQuery(repoId, "refs", ["evaluation", revision], () => evaluateRevision(repoId, revision), {
    enabled,
  });
export const useInspectedRefs = (repoId: RepoId) =>
  useRepoQuery(repoId, "refs", ["inspectedRefs"], () => inspectRefs(repoId, []));
/** `HEAD`, which is not among the refs. */
export const useHeadRef = (repoId: RepoId) =>
  useRepoQuery(repoId, "refs", ["headRef"], () => getSymbolicRef(repoId, "HEAD"));
export const useIndexEntries = (repoId: RepoId) =>
  useRepoQuery(repoId, "status", ["indexEntries"], () => getIndexEntries(repoId, []));
export const useRefFormat = (repoId: RepoId) =>
  useRepoQuery(repoId, "config", ["refFormat"], () => getRefFormat(repoId));
