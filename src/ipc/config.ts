import { useQuery } from "@tanstack/react-query";
import type { AttributesFile } from "@/bindings/AttributesFile";
import type { ConfigAlias } from "@/bindings/ConfigAlias";
import type { ConfigEntry } from "@/bindings/ConfigEntry";
import type { ConfigTarget } from "@/bindings/ConfigTarget";
import type { IdentityProfile } from "@/bindings/IdentityProfile";
import { call } from "./client";
import { appKey, queryClient, repoKey, useRepoQuery } from "./queries";
import type { RepoId } from "./types";

/** Every setting that applies, the winner last. Without a repository, those of the user. Secrets are masked. */
export const getConfigEntries = (repoId: RepoId | null) => call<ConfigEntry[]>("config_entries", { repoId });
/** Whether git would run this value as a program. Asked before writing it. */
export const runsProgram = (key: string, value: string) =>
  call<boolean>("config_runs_program", { key, value });
/** Fails when the setting has several values there: see `replaceSetting`. */
export const setSetting = (repoId: RepoId | null, target: ConfigTarget, key: string, value: string) =>
  call<void>("config_set", { repoId, target, key, value });
/** Adds a value next to those the setting has. */
export const addSetting = (repoId: RepoId | null, target: ConfigTarget, key: string, value: string) =>
  call<void>("config_add", { repoId, target, key, value });
/** One value in place of all. No restore point covers settings: ask first, or keep what is replaced. */
export const replaceSetting = (
  repoId: RepoId | null,
  target: ConfigTarget,
  key: string,
  value: string,
  confirmed: boolean,
) => call<void>("config_replace_all", { repoId, target, key, value, confirmed });
export const replaceValue = (
  repoId: RepoId,
  target: ConfigTarget,
  key: string,
  oldValue: string,
  newValue: string,
) => call<void>("config_replace_value", { repoId, target, key, old: oldValue, new: newValue });
export const unsetSetting = (repoId: RepoId | null, target: ConfigTarget, key: string, confirmed: boolean) =>
  call<void>("config_unset_all", { repoId, target, key, confirmed });
export const unsetValue = (
  repoId: RepoId,
  target: ConfigTarget,
  key: string,
  value: string,
  confirmed: boolean,
) => call<void>("config_unset_value", { repoId, target, key, value, confirmed });
export const renameSection = (repoId: RepoId, target: ConfigTarget, oldName: string, newName: string) =>
  call<void>("config_rename_section", { repoId, target, old: oldName, new: newName });
export const removeSection = (repoId: RepoId, target: ConfigTarget, section: string, confirmed: boolean) =>
  call<void>("config_remove_section", { repoId, target, section, confirmed });
/** `condition` is such as `gitdir:~/work/`, null for always. */
export const addInclude = (repoId: RepoId, target: ConfigTarget, condition: string | null, path: string) =>
  call<void>("config_add_include", { repoId, target, condition, path });
export const getAliases = (repoId: RepoId) => call<ConfigAlias[]>("config_aliases", { repoId });
/** Replaces the whole identity of a scope: what the profile leaves out is removed there. */
export const setIdentity = (repoId: RepoId, target: ConfigTarget, profile: IdentityProfile) =>
  call<void>("config_set_identity", { repoId, target, profile });

export const readMailmap = (repoId: RepoId) => call<string>("config_read_mailmap", { repoId });
/** Can be undone. */
export const writeMailmap = (repoId: RepoId, content: string) =>
  call<void>("config_write_mailmap", { repoId, content });
/** Who each `Name <email>` stands for. */
export const checkMailmap = (repoId: RepoId, contacts: string[]) =>
  call<string[]>("config_check_mailmap", { repoId, contacts });
export const readAttributes = (repoId: RepoId, file: AttributesFile) =>
  call<string>("config_read_attributes", { repoId, file });
/** Only the file of the worktree can be undone. */
export const writeAttributes = (repoId: RepoId, file: AttributesFile, content: string, confirmed: boolean) =>
  call<void>("config_write_attributes", { repoId, file, content, confirmed });

/** Read again each time it is shown: git may have been configured elsewhere, which nothing announces. */
export const useConfigEntries = (repoId: RepoId | null) =>
  useQuery({
    queryKey: repoId ? repoKey(repoId, "config", "entries") : appKey("config", "entries"),
    queryFn: () => getConfigEntries(repoId),
    staleTime: 0,
  });
export const useAliases = (repoId: RepoId) =>
  useRepoQuery(repoId, "config", ["aliases"], () => getAliases(repoId));
export const useMailmap = (repoId: RepoId) =>
  useRepoQuery(repoId, "status", ["mailmap"], () => readMailmap(repoId));
export const useAttributes = (repoId: RepoId, file: AttributesFile) =>
  useRepoQuery(repoId, "status", ["attributes", file], () => readAttributes(repoId, file));

/** After a change of the settings of the user, which every repository sees. */
export const refreshConfig = () =>
  queryClient.invalidateQueries({ predicate: ({ queryKey }) => queryKey[1] === "config" });
