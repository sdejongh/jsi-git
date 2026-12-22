import type { IgnoreExplanation } from "@/bindings/IgnoreExplanation";
import type { IgnoreFile } from "@/bindings/IgnoreFile";
import type { IndexFlags } from "@/bindings/IndexFlags";
import type { RemoveOptions } from "@/bindings/RemoveOptions";
import type { RepoPath } from "@/bindings/RepoPath";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import { getStatus } from "./status";
import type { RepoId } from "./types";

/** Opens a file in the editor of the settings, or the whole repository. */
export const openInEditor = (repoId: RepoId, path: RepoPath | null) =>
  call<void>("app_open_editor", { repoId, path });
/** Selects a file in the file manager. */
export const revealFile = (repoId: RepoId, path: RepoPath) => call<void>("app_reveal_file", { repoId, path });

/** Moves a tracked file. With `force`, replaces an existing one. Can be undone. */
export const renameFile = (repoId: RepoId, from: RepoPath, to: RepoPath, force: boolean) =>
  call<void>("file_rename", { repoId, from, to, force });
/** Removes tracked files, or only stops tracking them. Can be undone. */
export const removeFiles = (repoId: RepoId, paths: RepoPath[], options: RemoveOptions) =>
  call<void>("file_remove", { repoId, paths, options });
export const intentToAdd = (repoId: RepoId, paths: RepoPath[]) =>
  call<void>("file_intent_to_add", { repoId, paths });

/** Files whose changes git was told not to show. */
export const getIndexFlags = (repoId: RepoId) => call<IndexFlags[]>("file_flags", { repoId });
export const setIndexFlags = (
  repoId: RepoId,
  paths: RepoPath[],
  { assumeUnchanged, skipWorktree }: { assumeUnchanged?: boolean; skipWorktree?: boolean },
) => call<void>("file_set_flags", { repoId, paths, assumeUnchanged, skipWorktree });

/** False if the rule was there already. */
export const addIgnoreRule = (repoId: RepoId, file: IgnoreFile, pattern: string) =>
  call<boolean>("ignore_add", { repoId, file, pattern });
export const explainIgnored = (repoId: RepoId, paths: RepoPath[]) =>
  call<IgnoreExplanation[]>("ignore_explain", { repoId, paths });

export const useIndexFlags = (repoId: RepoId) =>
  useRepoQuery(repoId, "status", ["flags"], () => getIndexFlags(repoId));
export const useIgnoredFiles = (repoId: RepoId, enabled: boolean) =>
  useRepoQuery(
    repoId,
    "status",
    ["ignored"],
    async () => (await getStatus(repoId, { ignored: true })).files.filter((file) => file.kind === "ignored"),
    { enabled },
  );
export const useIgnoreExplanation = (repoId: RepoId, path: RepoPath) =>
  useRepoQuery(
    repoId,
    "status",
    ["ignoreRule", path],
    async () => (await explainIgnored(repoId, [path]))[0] ?? null,
    { enabled: path !== "" },
  );
