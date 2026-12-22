import type { Subtree } from "@/bindings/Subtree";
import type { SubtreeOptions } from "@/bindings/SubtreeOptions";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { RepoId } from "./types";

/** `git subtree` is a separate program that some installations lack. */
export const hasSubtree = (repoId: RepoId) => call<boolean>("subtree_installed", { repoId });
/** Found by the messages of the commits, so without the program too. */
export const listSubtrees = (repoId: RepoId) => call<Subtree[]>("subtree_list", { repoId });

export interface SubtreeSource {
  prefix: string;
  repository: string;
  reference: string;
}
export const addSubtree = (repoId: RepoId, opId: string, source: SubtreeSource, options: SubtreeOptions) => {
  const { prefix, repository, reference } = source;
  return call<void>("subtree_add", { repoId, prefix, repository, reference, options, opId });
};
export const pullSubtree = (repoId: RepoId, opId: string, source: SubtreeSource, options: SubtreeOptions) => {
  const { prefix, repository, reference } = source;
  return call<void>("subtree_pull", { repoId, prefix, repository, reference, options, opId });
};
/** Merges a commit that is already here. */
export const mergeSubtree = (
  repoId: RepoId,
  opId: string,
  prefix: string,
  commit: string,
  options: SubtreeOptions,
) => call<void>("subtree_merge", { repoId, prefix, commit, options, opId });
/** What reaches the server cannot be undone. */
export const pushSubtree = (
  repoId: RepoId,
  opId: string,
  prefix: string,
  repository: string,
  branch: string,
) => call<void>("subtree_push", { repoId, prefix, repository, branch, opId });
/** Extracts the history of the folder. Returns the id of its last commit. */
export const splitSubtree = (repoId: RepoId, opId: string, prefix: string, branch: string | null) =>
  call<string>("subtree_split", { repoId, prefix, branch, opId });

export const useSubtreeInstalled = (repoId: RepoId) =>
  useRepoQuery(repoId, "config", ["subtreeInstalled"], () => hasSubtree(repoId));
export const useSubtrees = (repoId: RepoId) =>
  useRepoQuery(repoId, "refs", ["subtrees"], () => listSubtrees(repoId));
