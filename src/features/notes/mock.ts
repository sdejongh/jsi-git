import type { NoteRef } from "@/bindings/NoteRef";
import type { NotesConflict } from "@/bindings/NotesConflict";
import type { NotesMergeStrategy } from "@/bindings/NotesMergeStrategy";
import type { NotesNamespaces } from "@/bindings/NotesNamespaces";
import { changed, logCommand, type MockHandlers, mockError } from "@/ipc/mock";
import type { MockRepo } from "@/ipc/mock/data";
import type { RepoId } from "@/ipc/types";
import { headOid, openRepo, resolve, restoring, takeRestorePoint } from "@/sequencer/mock";

type Place = { repoId: RepoId; namespace?: string };
type One = Place & { object: string };

const defaultRef = "refs/notes/commits";

interface State {
  /** Texts by object, by namespace. */
  notes: Map<string, Map<string, string>>;
  merge: { into: string; decided: Map<string, string>; conflicts: Map<string, string> } | null;
}
const states = new WeakMap<MockRepo, State>();
/** harbor-api has a note on its current commit, and another list that disagrees. */
function stateOf(repoId: RepoId): State {
  const repo = openRepo(repoId);
  const known = states.get(repo);
  if (known) return known;
  const notes: State["notes"] = new Map();
  if (repo.repo.name === "harbor-api") {
    const head = headOid(repo);
    const parent = resolve(repo, `${head}~1`).oid;
    notes.set(
      defaultRef,
      new Map([
        [head, "Tested on staging with 200 requests a second.\nThe limit holds.\n"],
        [parent, "To mention in the release notes.\n"],
      ]),
    );
    notes.set("refs/notes/review", new Map([[head, "Reviewed by Lina: fine.\n"]]));
  }
  const state = { notes, merge: null };
  states.set(repo, state);
  return state;
}
const listOf = ({ repoId, namespace = defaultRef }: Place) => {
  const { notes } = stateOf(repoId);
  const list = notes.get(namespace) ?? new Map<string, string>();
  notes.set(namespace, list);
  return list;
};
const oidOf = (repoId: RepoId, revision: string) => resolve(openRepo(repoId), revision).oid;

function save(place: Place, operation: string, change: (list: Map<string, string>) => void): void {
  const state = stateOf(place.repoId);
  takeRestorePoint(
    place.repoId,
    operation,
    (place.namespace ?? defaultRef).replace("refs/notes/", ""),
    restoring(
      () => state.notes,
      (notes) => {
        state.notes = notes;
      },
    ),
  );
  change(listOf(place));
  logCommand(place.repoId, ["notes", operation]);
  changed(place.repoId, "refs");
}

export const mockHandlers: MockHandlers = {
  notes_namespaces: ({ repoId }: { repoId: RepoId }): NotesNamespaces => ({
    refs: [...stateOf(repoId).notes].filter(([, list]) => list.size > 0).map(([name]) => name),
    defaultRef,
  }),
  notes_list: (place: Place): NoteRef[] =>
    [...(stateOf(place.repoId).notes.get(place.namespace ?? defaultRef) ?? [])].map(([object]) => ({
      object,
      note: object.split("").reverse().join(""),
    })),
  notes_show: ({ object, ...place }: One) =>
    stateOf(place.repoId)
      .notes.get(place.namespace ?? defaultRef)
      ?.get(oidOf(place.repoId, object)) ?? null,
  notes_set: ({ object, text, ...place }: One & { text: string }) =>
    save(place, "notesSet", (list) => list.set(oidOf(place.repoId, object), `${text.trim()}\n`)),
  notes_append: ({ object, text, ...place }: One & { text: string }) =>
    save(place, "notesAppend", (list) => {
      const oid = oidOf(place.repoId, object);
      const before = list.get(oid);
      list.set(oid, before ? `${before}\n${text.trim()}\n` : `${text.trim()}\n`);
    }),
  notes_remove: ({ object, ...place }: One) =>
    save(place, "notesRemove", (list) => list.delete(oidOf(place.repoId, object))),
  notes_copy: ({ from, to, force, ...place }: Place & { from: string; to: string; force: boolean }) => {
    const list = listOf(place);
    const target = oidOf(place.repoId, to);
    if (list.has(target) && !force)
      throw mockError("alreadyExists", `Cannot copy notes. Found existing notes`);
    save(place, "notesCopy", () => list.set(target, list.get(oidOf(place.repoId, from)) ?? ""));
  },
  notes_prune: (place: Place) => save(place, "notesPrune", () => {}),
  notes_merge: ({
    source,
    strategy,
    ...place
  }: Place & { source: string; strategy: NotesMergeStrategy }): NotesConflict[] => {
    const state = stateOf(place.repoId);
    const own = listOf(place);
    const theirs = listOf({ repoId: place.repoId, namespace: source });
    const conflicts = new Map<string, string>();
    const next = new Map(own);
    for (const [object, text] of theirs) {
      const mine = own.get(object);
      if (mine === undefined || mine === text || strategy === "theirs") next.set(object, text);
      else if (strategy === "manual") {
        conflicts.set(object, `<<<<<<< ${place.namespace}\n${mine}=======\n${text}>>>>>>> ${source}\n`);
      } else if (strategy !== "ours") next.set(object, `${mine}\n${text}`);
    }
    if (conflicts.size > 0) {
      state.merge = { into: place.namespace ?? defaultRef, decided: next, conflicts };
      changed(place.repoId, "refs");
    } else save(place, "notesMerge", () => state.notes.set(place.namespace ?? defaultRef, next));
    return [...conflicts].map(([object, content]) => ({ object, content }));
  },
  notes_merge_conflicts: ({ repoId }: { repoId: RepoId }): NotesConflict[] =>
    [...(stateOf(repoId).merge?.conflicts ?? [])].map(([object, content]) => ({ object, content })),
  notes_resolve_conflict: ({ repoId, object, content }: One & { content: string }) => {
    stateOf(repoId).merge?.conflicts.set(object, content);
    changed(repoId, "refs");
  },
  notes_commit_merge: ({ repoId }: { repoId: RepoId }) => {
    const state = stateOf(repoId);
    if (!state.merge) throw mockError("noOperationInProgress", "no merge of notes is in progress");
    const { into, decided, conflicts } = state.merge;
    save({ repoId, namespace: into }, "notesMerge", () =>
      state.notes.set(into, new Map([...decided, ...conflicts])),
    );
    state.merge = null;
  },
  notes_abort_merge: ({ repoId, confirmed }: { repoId: RepoId; confirmed?: boolean }) => {
    if (!confirmed) throw mockError("confirmationRequired", "abandoning the resolutions of notes");
    stateOf(repoId).merge = null;
    changed(repoId, "refs");
  },
};
