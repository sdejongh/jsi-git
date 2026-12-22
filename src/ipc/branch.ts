import type { LocalBranch } from "@/bindings/LocalBranch";
import type { LocalChanges } from "@/bindings/LocalChanges";
import type { RemoteBranch } from "@/bindings/RemoteBranch";
import type { SwitchOutcome } from "@/bindings/SwitchOutcome";
import type { SwitchTarget } from "@/bindings/SwitchTarget";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { Branch, BranchList, RepoId, StashEntry, Tag } from "./types";

export const listBranches = (repoId: RepoId) => call<BranchList>("branch_list", { repoId });
/** `changes` says what to do with local changes; without it a switch that would lose some is "blocked". */
export const switchBranch = (repoId: RepoId, target: SwitchTarget, changes: LocalChanges, opId: string) =>
  call<SwitchOutcome>("branch_switch", { repoId, target, changes, opId });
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
