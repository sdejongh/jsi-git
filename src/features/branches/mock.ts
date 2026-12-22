import type { CreateBranchOptions } from "@/bindings/CreateBranchOptions";
import type { DeleteBranchOutcome } from "@/bindings/DeleteBranchOutcome";
import type { LocalBranch } from "@/bindings/LocalBranch";
import type { LocalChanges } from "@/bindings/LocalChanges";
import type { SwitchOutcome } from "@/bindings/SwitchOutcome";
import type { SwitchTarget } from "@/bindings/SwitchTarget";
import { asOperation, changed, logCommand, type MockHandlers, mockError, mockRepo, pause } from "@/ipc/mock";
import type { MockRepo } from "@/ipc/mock/data";
import { ancestors, findCommit, headOf, moveLabel, newOid, refsChanged, tipOf } from "@/ipc/mock/refs";
import { restorePoint } from "@/ipc/mock/worktree";
import type { RepoId } from "@/ipc/types";

type Repo = { repoId: RepoId };
type Named = Repo & { name: string };

const descriptions = new WeakMap<MockRepo, Map<string, string>>();
function descriptionsOf(repoId: RepoId): Map<string, string> {
  const repo = mockRepo(repoId);
  let known = descriptions.get(repo);
  if (!known) {
    known = new Map([
      ["feat/csv-export", "Export invoices as CSV for accountants. Waiting for the column names."],
    ]);
    descriptions.set(repo, known);
  }
  return known;
}

function branchOf(repo: MockRepo, name: string): LocalBranch {
  const branch = repo.branches.local.find((item) => item.name === name);
  if (!branch) throw mockError("revisionNotFound", `error: branch '${name}' not found`);
  return branch;
}

function upstreamOf(repo: MockRepo, fullName: string | null): LocalBranch["upstream"] {
  const found = repo.branches.remote.find((branch) => branch.fullName === fullName);
  if (!found) return null;
  return {
    name: `${found.remote}/${found.name}`,
    fullName: found.fullName,
    remote: found.remote,
    gone: false,
    ahead: 0,
    behind: 0,
  };
}

function create(repo: MockRepo, name: string, { start = "HEAD", track, force }: CreateBranchOptions): void {
  const { local, remote } = repo.branches;
  const known = local.find((branch) => branch.name === name);
  if (known && !force) throw mockError("alreadyExists", `fatal: a branch named '${name}' already exists`);
  if (known?.worktree) {
    throw mockError("branchCheckedOut", `fatal: cannot force update the branch '${name}' used by a worktree`);
  }
  const commit = findCommit(repo, start);
  const followed = remote.find((item) => item.fullName === start || `${item.remote}/${item.name}` === start);
  const upstream =
    track === false || !followed ? (known?.upstream ?? null) : upstreamOf(repo, followed.fullName);
  if (known) Object.assign(known, { tip: tipOf(commit), upstream });
  else {
    const fullName = `refs/heads/${name}`;
    local.push({ name, fullName, isHead: false, upstream, worktree: null, tip: tipOf(commit) });
  }
  moveLabel(repo, "localBranch", name, commit.oid);
}

function createBranch({ repoId, name, options }: Named & { options: CreateBranchOptions | null }): void {
  const repo = mockRepo(repoId);
  if (options?.force) restorePoint(repoId, "branchCreate", name);
  create(repo, name, options ?? {});
  logCommand(repoId, ["branch", ...(options?.force ? ["--force"] : []), name, options?.start ?? "HEAD"]);
  refsChanged(repoId);
}

function describeTarget(target: SwitchTarget): string[] {
  if (target.type === "newBranch") return ["--create", target.name, target.start ?? "HEAD"];
  if (target.type === "detached") return ["--detach", target.revision];
  return [target.name];
}

/** Two files of the first repository are different on develop: its changes block the switch. */
const contested = ["src/config.rs", "src/routes/session.rs"];

async function switchBranch({
  repoId,
  target,
  changes,
}: Repo & { target: SwitchTarget; changes: LocalChanges | null }): Promise<SwitchOutcome> {
  const repo = mockRepo(repoId);
  await pause(260);
  const name = target.type === "detached" ? null : target.name;
  const how = changes ?? "keep";
  const blocking = repo.files.filter((file) => file.kind === "tracked" && contested.includes(file.path));
  const isBlocked = blocking.length > 0 && name === "develop";
  if (isBlocked && how === "keep") {
    return { type: "blocked", files: blocking.map((file) => file.path), untracked: [] };
  }
  const { local } = repo.branches;
  if (target.type === "branch") {
    const { worktree } = branchOf(repo, target.name);
    if (worktree && !local.some((branch) => branch.isHead && branch.name === target.name)) {
      throw mockError("branchCheckedOut", `fatal: '${name}' is already used by worktree at '${worktree}'`);
    }
  }
  if (how === "discard") restorePoint(repoId, "switch", name);
  const from = local.find((branch) => branch.isHead);
  const base = headOf(repo).oid;
  if (target.type === "newBranch") create(repo, target.name, target);
  for (const branch of local) {
    branch.isHead = branch.name === name;
    if (branch.isHead) branch.worktree = repo.repo.path;
    else if (branch === from) branch.worktree = null;
  }
  const head = target.type === "detached" ? findCommit(repo, target.revision) : headOf(repo);
  repo.summary.branch.oid = head.oid;
  for (const branch of [from, local.find((item) => item.isHead)]) {
    if (branch) moveLabel(repo, "localBranch", branch.name, branch.tip.oid);
  }
  logCommand(repoId, ["switch", ...describeTarget(target)], { durationMs: 64 });
  let stash = null;
  if (how === "stash" && repo.files.length > 0) {
    stash = { index: 0, oid: newOid() };
    repo.stashes = [
      {
        ...stash,
        message: `WIP on ${from?.name ?? "HEAD"}`,
        branch: from?.name ?? null,
        base,
        time: Math.floor(Date.now() / 1000),
        hasUntracked: false,
      },
      ...repo.stashes.map((entry) => ({ ...entry, index: entry.index + 1 })),
    ];
  }
  if (how === "stash" || how === "discard") {
    repo.files = repo.files.filter((file) => file.kind === "untracked");
  }
  refsChanged(repoId, "status", "stash");
  return { type: "switched", stash, conflicts: [], notRestored: [] };
}

function rename({ repoId, from, to }: Repo & { from: string; to: string }): void {
  const repo = mockRepo(repoId);
  if (repo.branches.local.some((branch) => branch.name === to)) {
    throw mockError("alreadyExists", `fatal: a branch named '${to}' already exists`);
  }
  const branch = branchOf(repo, from);
  moveLabel(repo, "localBranch", from, null);
  Object.assign(branch, { name: to, fullName: `refs/heads/${to}` });
  moveLabel(repo, "localBranch", to, branch.tip.oid);
  const texts = descriptionsOf(repoId);
  const text = texts.get(from);
  if (text) texts.set(to, text);
  texts.delete(from);
  logCommand(repoId, ["branch", "--move", from, to]);
  refsChanged(repoId, "config");
}

function remove({ repoId, name, force }: Named & { force: boolean }): DeleteBranchOutcome {
  const repo = mockRepo(repoId);
  const branch = branchOf(repo, name);
  if (branch.worktree) {
    throw mockError("branchCheckedOut", `error: cannot delete branch '${name}' used by worktree`);
  }
  const { oid } = branch.tip;
  if (!force) {
    const { upstream } = branch;
    const known = ancestors(
      repo,
      upstream && !upstream.gone ? findCommit(repo, upstream.fullName).oid : headOf(repo).oid,
    );
    const own = ancestors(repo, oid);
    const commits = repo.commits.filter((commit) => own.has(commit.oid) && !known.has(commit.oid));
    if (commits.length > 0) {
      const elsewhere = new Set(
        [...repo.branches.local, ...repo.branches.remote]
          .filter((other) => other.fullName !== branch.fullName)
          .flatMap((other) => [...ancestors(repo, other.tip.oid)]),
      );
      return {
        type: "notMerged",
        oid,
        commits: commits.slice(0, 200).map(tipOf),
        total: commits.length,
        onlyHere: commits.filter((commit) => !elsewhere.has(commit.oid)).length,
      };
    }
  }
  restorePoint(repoId, "branchDelete", name);
  repo.branches.local = repo.branches.local.filter((item) => item !== branch);
  moveLabel(repo, "localBranch", name, null);
  logCommand(repoId, ["branch", force ? "-D" : "--delete", name]);
  refsChanged(repoId);
  return { type: "deleted", oid };
}

function listMerged({ repoId, into }: Repo & { into: string }): string[] {
  const repo = mockRepo(repoId);
  const reached = ancestors(repo, findCommit(repo, into).oid);
  return [...repo.branches.local, ...repo.branches.remote]
    .filter((branch) => reached.has(branch.tip.oid))
    .map((branch) => branch.fullName);
}

export const mockHandlers: MockHandlers = {
  branch_list_merged: listMerged,
  branch_create: createBranch,
  branch_switch: asOperation("branch_switch", switchBranch),
  branch_rename: rename,
  branch_delete: remove,
  branch_set_upstream: ({ repoId, name, upstream }: Named & { upstream: string | null }) => {
    const repo = mockRepo(repoId);
    branchOf(repo, name).upstream = upstreamOf(repo, upstream);
    logCommand(repoId, ["branch", upstream ? `--set-upstream-to=${upstream}` : "--unset-upstream", name]);
    refsChanged(repoId, "config");
  },
  branch_description: ({ repoId, name }: Named) => descriptionsOf(repoId).get(name) ?? null,
  branch_set_description: ({ repoId, name, description }: Named & { description: string | null }) => {
    if (description) descriptionsOf(repoId).set(name, description);
    else descriptionsOf(repoId).delete(name);
    changed(repoId, "config");
  },
};
