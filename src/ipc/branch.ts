import { useQueries } from "@tanstack/react-query";
import type { BranchComparison } from "@/bindings/BranchComparison";
import type { CreateBranchOptions } from "@/bindings/CreateBranchOptions";
import type { DeleteBranchOutcome } from "@/bindings/DeleteBranchOutcome";
import type { LocalBranch } from "@/bindings/LocalBranch";
import type { LocalChanges } from "@/bindings/LocalChanges";
import type { RemoteBranch } from "@/bindings/RemoteBranch";
import type { SwitchOutcome } from "@/bindings/SwitchOutcome";
import type { SwitchTarget } from "@/bindings/SwitchTarget";
import { call } from "./client";
import { repoKey, useRepoQuery } from "./queries";
import type { Branch, BranchList, RepoId, StashEntry, Tag } from "./types";

export const listBranches = (repoId: RepoId) => call<BranchList>("branch_list", { repoId });
/** `changes` says what to do with local changes; without it a switch that would lose some is "blocked". */
export const switchBranch = (repoId: RepoId, target: SwitchTarget, changes: LocalChanges, opId: string) =>
  call<SwitchOutcome>("branch_switch", { repoId, target, changes, opId });
/** Without a starting point, from HEAD. `force` moves a branch that exists, and can be undone. */
export const createBranch = (repoId: RepoId, name: string, options: CreateBranchOptions = {}) =>
  call<void>("branch_create", { repoId, name, options });
export const renameBranch = (repoId: RepoId, from: string, to: string) =>
  call<void>("branch_rename", { repoId, from, to, force: false });
/** Without `force`, a branch with commits that are nowhere else stays, and they are listed. */
export const deleteBranch = (repoId: RepoId, name: string, force: boolean) =>
  call<DeleteBranchOutcome>("branch_delete", { repoId, name, force });
/** `upstream` is a full name, such as `refs/remotes/origin/main`. Null follows nothing. */
export const setUpstream = (repoId: RepoId, name: string, upstream: string | null) =>
  call<void>("branch_set_upstream", { repoId, name, upstream });
export const getBranchDescription = (repoId: RepoId, name: string) =>
  call<string | null>("branch_description", { repoId, name });
export const setBranchDescription = (repoId: RepoId, name: string, description: string | null) =>
  call<void>("branch_set_description", { repoId, name, description });
/** Full names of the branches, local and remote, whose commits are all in `into`. */
export const listMergedBranches = (repoId: RepoId, into: string) =>
  call<string[]>("branch_list_merged", { repoId, into });
/** What each side has that the other does not. At most 200 commits are listed for each. */
export const compareBranches = (repoId: RepoId, left: string, right: string) =>
  call<BranchComparison>("branch_compare", { repoId, left, right });
export const listTags = (repoId: RepoId) => call<Tag[]>("tag_list", { repoId });
export const listStashes = (repoId: RepoId) => call<StashEntry[]>("stash_list", { repoId });

const fromLocal = ({ name, fullName, isHead, upstream, worktree, tip }: LocalBranch): Branch => ({
  name,
  shortName: name,
  fullName,
  remote: null,
  isDefault: false,
  current: isHead,
  upstream: upstream?.name ?? null,
  upstreamGone: upstream?.gone ?? false,
  ahead: upstream?.ahead ?? 0,
  behind: upstream?.behind ?? 0,
  worktree,
  sha: tip.oid,
  tip,
});

const fromRemote = ({ name, fullName, remote, isDefault, tip }: RemoteBranch): Branch => ({
  name: `${remote}/${name}`,
  shortName: name,
  fullName,
  remote,
  isDefault,
  current: false,
  upstream: null,
  upstreamGone: false,
  ahead: 0,
  behind: 0,
  worktree: null,
  sha: tip.oid,
  tip,
});

/** Local branches, then remote ones. */
export const toBranches = ({ local, remote }: BranchList): Branch[] => [
  ...local.map(fromLocal),
  ...remote.map(fromRemote),
];

export const useBranches = (repoId: RepoId) =>
  useRepoQuery(repoId, "refs", ["branches"], () => listBranches(repoId).then(toBranches));
export const useTags = (repoId: RepoId) => useRepoQuery(repoId, "refs", ["tags"], () => listTags(repoId));
export const useStashes = (repoId: RepoId) =>
  useRepoQuery(repoId, "stash", ["list"], () => listStashes(repoId));
export const useMergedBranches = (repoId: RepoId, into: string | null) =>
  useRepoQuery(repoId, "refs", ["merged", into], () => listMergedBranches(repoId, into as string), {
    enabled: into !== null,
  });
export const useBranchDescription = (repoId: RepoId, name: string, enabled = true) =>
  useRepoQuery(repoId, "config", ["description", name], () => getBranchDescription(repoId, name), {
    enabled,
  });
export const useBranchComparison = (repoId: RepoId, left: string | null, right: string | null) =>
  useRepoQuery(
    repoId,
    "refs",
    ["branchComparison", left, right],
    () => compareBranches(repoId, left as string, right as string),
    { enabled: left !== null && right !== null && left !== right },
  );

/** Several comparisons at once, in the order of `pairs`. A pair without a left side is not compared. */
export function useBranchComparisons(
  repoId: RepoId,
  pairs: readonly { left: string | null; right: string }[],
): (BranchComparison | undefined)[] {
  return useQueries({
    queries: pairs.map(({ left, right }) => ({
      queryKey: repoKey(repoId, "refs", "branchComparison", left, right),
      queryFn: () => compareBranches(repoId, left as string, right),
      enabled: left !== null,
    })),
    combine: (results) => results.map(({ data }) => data),
  });
}
