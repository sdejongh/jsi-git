import type { DiffOptions } from "@/bindings/DiffOptions";
import type { DiffTarget } from "@/bindings/DiffTarget";
import type { FileDiff } from "@/bindings/FileDiff";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { RepoId, Status } from "./types";

export const getStatus = (repoId: RepoId) => call<Status>("status_get", { repoId });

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

export const useStatus = (repoId: RepoId) =>
  useRepoQuery(repoId, "status", ["entries"], () => getStatus(repoId));
