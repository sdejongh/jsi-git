import type { NoteRef } from "@/bindings/NoteRef";
import type { NotesConflict } from "@/bindings/NotesConflict";
import type { NotesMergeStrategy } from "@/bindings/NotesMergeStrategy";
import type { NotesNamespaces } from "@/bindings/NotesNamespaces";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { RepoId } from "./types";

/* A namespace is a full ref, such as `refs/notes/commits`. Every change here can be undone. */

export const getNamespaces = (repoId: RepoId) => call<NotesNamespaces>("notes_namespaces", { repoId });
export const listNotes = (repoId: RepoId, namespace: string) =>
  call<NoteRef[]>("notes_list", { repoId, namespace });
export const getNote = (repoId: RepoId, namespace: string, object: string) =>
  call<string | null>("notes_show", { repoId, namespace, object });
/** Creates or replaces a note. */
export const setNote = (repoId: RepoId, namespace: string, object: string, text: string) =>
  call<void>("notes_set", { repoId, namespace, object, text });
/** Adds a paragraph. */
export const appendNote = (repoId: RepoId, namespace: string, object: string, text: string) =>
  call<void>("notes_append", { repoId, namespace, object, text });
export const removeNote = (repoId: RepoId, namespace: string, object: string) =>
  call<void>("notes_remove", { repoId, namespace, object });
export const copyNote = (repoId: RepoId, namespace: string, from: string, to: string, force: boolean) =>
  call<void>("notes_copy", { repoId, namespace, from, to, force });
/** Removes the notes of objects that do not exist any more. */
export const pruneNotes = (repoId: RepoId, namespace: string) =>
  call<void>("notes_prune", { repoId, namespace });
/** Returns what is left to decide, with the strategy "manual": then `resolveNote` and `commitNotesMerge`. */
export const mergeNotes = (
  repoId: RepoId,
  namespace: string,
  source: string,
  strategy: NotesMergeStrategy,
  opId: string,
) => call<NotesConflict[]>("notes_merge", { repoId, namespace, source, strategy, opId });
export const getNotesConflicts = (repoId: RepoId) =>
  call<NotesConflict[]>("notes_merge_conflicts", { repoId });
export const resolveNote = (repoId: RepoId, object: string, content: string) =>
  call<void>("notes_resolve_conflict", { repoId, object, content });
export const commitNotesMerge = (repoId: RepoId) => call<void>("notes_commit_merge", { repoId });
/** What was decided is lost for good: ask first. */
export const abortNotesMerge = (repoId: RepoId, confirmed: boolean) =>
  call<void>("notes_abort_merge", { repoId, confirmed });

export const useNamespaces = (repoId: RepoId) =>
  useRepoQuery(repoId, "refs", ["notes", "namespaces"], () => getNamespaces(repoId));
export const useNotes = (repoId: RepoId, namespace: string | undefined) =>
  useRepoQuery(repoId, "refs", ["notes", "list", namespace], () => listNotes(repoId, namespace as string), {
    enabled: namespace !== undefined,
  });
export const useNote = (repoId: RepoId, namespace: string | null, object: string) =>
  useRepoQuery(
    repoId,
    "refs",
    ["notes", "text", namespace, object],
    () => getNote(repoId, namespace as string, object),
    { enabled: namespace !== null },
  );
export const useNotesConflicts = (repoId: RepoId) =>
  useRepoQuery(repoId, "refs", ["notes", "conflicts"], () => getNotesConflicts(repoId));

/** Which objects have a note, and in which namespaces. */
async function readAnnotated(repoId: RepoId): Promise<Record<string, string[]>> {
  const { refs } = await getNamespaces(repoId);
  const lists = await Promise.all(refs.map((namespace) => listNotes(repoId, namespace)));
  const found: Record<string, string[]> = {};
  refs.forEach((namespace, i) => {
    for (const { object } of lists[i] ?? []) found[object] = [...(found[object] ?? []), namespace];
  });
  return found;
}
export const useAnnotated = (repoId: RepoId) =>
  useRepoQuery(repoId, "refs", ["notes", "annotated"], () => readAnnotated(repoId));
