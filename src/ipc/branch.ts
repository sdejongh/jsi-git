import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { Branch, RepoId, StashEntry, TagInfo } from "./types";

export const listBranches = (repoId: RepoId) => call<Branch[]>("branch_list", { repoId });
export const switchBranch = (repoId: RepoId, name: string) => call<void>("branch_switch", { repoId, name });
export const listTags = (repoId: RepoId) => call<TagInfo[]>("tag_list", { repoId });
export const listStashes = (repoId: RepoId) => call<StashEntry[]>("stash_list", { repoId });

export const useBranches = (repoId: RepoId) =>
  useRepoQuery(repoId, "refs", ["branches"], () => listBranches(repoId));
export const useTags = (repoId: RepoId) => useRepoQuery(repoId, "refs", ["tags"], () => listTags(repoId));
export const useStashes = (repoId: RepoId) =>
  useRepoQuery(repoId, "stash", ["list"], () => listStashes(repoId));
