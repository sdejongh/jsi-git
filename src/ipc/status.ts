import type { DiffOptions } from "@/bindings/DiffOptions";
import type { DiffSides } from "@/bindings/DiffSides";
import type { DiffTarget } from "@/bindings/DiffTarget";
import type { FileDiff } from "@/bindings/FileDiff";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { RepoId, StatusEntry } from "./types";

export const getStatus = (repoId: RepoId) => call<StatusEntry[]>("status_get", { repoId });

export interface FileToCompare {
  target: DiffTarget;
  path: string;
  originalPath: string | null;
}
/** Null when the file has no difference any more. */
export const getFileDiff = (repoId: RepoId, file: FileToCompare, options: DiffOptions) =>
  call<FileDiff | null>("diff_file", { repoId, ...file, options });
/** Both versions of the file, to show images or the lines that did not change. */
export const getDiffSides = (repoId: RepoId, file: FileToCompare) =>
  call<DiffSides | null>("diff_sides", { repoId, ...file });

export const useStatus = (repoId: RepoId) =>
  useRepoQuery(repoId, "status", ["entries"], () => getStatus(repoId));
