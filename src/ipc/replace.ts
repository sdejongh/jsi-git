import type { Replacement } from "@/bindings/Replacement";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { RepoId } from "./types";

/* Every change here can be undone. `force` replaces the replacement that an object already has. */

export const listReplacements = (repoId: RepoId) => call<Replacement[]>("replace_list", { repoId });
export const createReplacement = (repoId: RepoId, object: string, replacement: string, force: boolean) =>
  call<void>("replace_create", { repoId, object, replacement, force });
/** Gives a commit other parents, or none. */
export const graftCommit = (repoId: RepoId, commit: string, parents: string[], force: boolean) =>
  call<void>("replace_graft", { repoId, commit, parents, force });
/** Replaces an object by an edited copy, given raw. Returns the id of the copy. */
export const editObject = (repoId: RepoId, object: string, content: string, force: boolean) =>
  call<string>("replace_edit", { repoId, object, content, force });
export const deleteReplacement = (repoId: RepoId, original: string) =>
  call<void>("replace_delete", { repoId, original });
/** Turns the obsolete file `info/grafts` into replacements. */
export const convertGrafts = (repoId: RepoId) => call<void>("replace_convert_grafts", { repoId });

export const useReplacements = (repoId: RepoId) =>
  useRepoQuery(repoId, "refs", ["replacements"], () => listReplacements(repoId));
