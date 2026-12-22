import type { AddSubmoduleOptions } from "@/bindings/AddSubmoduleOptions";
import type { Submodule } from "@/bindings/Submodule";
import type { UpdateSubmoduleOptions } from "@/bindings/UpdateSubmoduleOptions";
import type { WorktreeContent } from "@/bindings/WorktreeContent";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { RepoId } from "./types";

/** With `recursive`, those inside other submodules too. */
export const listSubmodules = (repoId: RepoId, recursive: boolean) =>
  call<Submodule[]>("submodule_list", { repoId, recursive });
/** What emptying or removing it would delete, in those inside it too. */
export const getSubmoduleContent = (repoId: RepoId, path: string) =>
  call<WorktreeContent>("submodule_content", { repoId, path });
/** Clones a repository into a folder and stages it. */
export const addSubmodule = (
  repoId: RepoId,
  opId: string,
  url: string,
  path: string | null,
  options: AddSubmoduleOptions,
) => call<void>("submodule_add", { repoId, url, path, options, opId });
/** Copies the addresses to the configuration. No path means all of them, here and below. */
export const initSubmodules = (repoId: RepoId, paths: string[]) =>
  call<void>("submodule_init", { repoId, paths });
/** `confirmed` is needed with `force`, which discards the changes of the submodules. */
export const updateSubmodules = (
  repoId: RepoId,
  opId: string,
  paths: string[],
  options: UpdateSubmoduleOptions,
  confirmed: boolean,
) => call<void>("submodule_update", { repoId, paths, options, confirmed, opId });
export const syncSubmodules = (repoId: RepoId, paths: string[], recursive: boolean) =>
  call<void>("submodule_sync", { repoId, paths, recursive });
/** Empties the folders, and keeps the submodules in the project. */
export const deinitSubmodules = (
  repoId: RepoId,
  opId: string,
  paths: string[],
  force: boolean,
  confirmed: boolean,
) => call<void>("submodule_deinit", { repoId, paths, force, all: paths.length === 0, confirmed, opId });
export const removeSubmodule = (
  repoId: RepoId,
  opId: string,
  path: string,
  force: boolean,
  confirmed: boolean,
) => call<void>("submodule_remove", { repoId, path, force, confirmed, opId });
/** The branch that an update to the latest version follows. Null follows the default one. */
export const setSubmoduleBranch = (repoId: RepoId, path: string, branch: string | null) =>
  call<void>("submodule_set_branch", { repoId, path, branch });
export const setSubmoduleUrl = (repoId: RepoId, path: string, url: string) =>
  call<void>("submodule_set_url", { repoId, path, url });
export const fetchSubmodules = (repoId: RepoId, opId: string, recursive: boolean) =>
  call<void>("submodule_fetch", { repoId, recursive, opId });
/** Runs a command of the user in each one. The output also comes with `console:output`. */
export const runInSubmodules = (repoId: RepoId, opId: string, command: string, recursive: boolean) =>
  call<string>("submodule_foreach", { repoId, command, recursive, confirmed: true, opId });

export const useSubmodules = (repoId: RepoId) =>
  useRepoQuery(repoId, "status", ["submodules"], () => listSubmodules(repoId, true));
