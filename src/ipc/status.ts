import type { DiffOptions } from "@/bindings/DiffOptions";
import type { DiffSides } from "@/bindings/DiffSides";
import type { DiffTarget } from "@/bindings/DiffTarget";
import type { FileDiff } from "@/bindings/FileDiff";
import type { Status } from "@/bindings/Status";
import type { StatusOptions } from "@/bindings/StatusOptions";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { RepoId } from "./types";

export const getStatus = (repoId: RepoId, options?: StatusOptions) =>
  call<Status>("status_get", { repoId, options });

export interface FileToCompare {
  target: DiffTarget;
  path: string;
  originalPath: string | null;
}
/** Null when the file has no difference any more. */
export const getFileDiff = (
  repoId: RepoId,
  { target, path, originalPath }: FileToCompare,
  options: DiffOptions = {},
) => call<FileDiff | null>("diff_file", { repoId, target, path, originalPath, options });
/** Both versions of the file, to show images or the lines that did not change. */
export const getDiffSides = (repoId: RepoId, { target, path, originalPath }: FileToCompare) =>
  call<DiffSides | null>("diff_sides", { repoId, target, path, originalPath });

export const useStatus = (repoId: RepoId) =>
  useRepoQuery(repoId, "status", ["entries"], () => getStatus(repoId));
