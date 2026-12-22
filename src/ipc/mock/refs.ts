/** Changes to the refs of a mock repository, kept in line with the labels of the history. */
import type { BranchTip } from "@/bindings/BranchTip";
import type { Commit } from "@/bindings/Commit";
import type { RefLabel } from "@/bindings/RefLabel";
import type { RepoId, Scope } from "../types";
import { changed, mockError } from "./core";
import { countOnly, type MockRepo } from "./data";
import { mockRepo } from "./handlers";
import { createOid, createRandom, refLabel } from "./history";

let made = 0;
export const newOid = () => createOid(createRandom(700_000 + ++made));

export const tipOf = ({ oid, subject, author, committer }: Commit): BranchTip => ({
  oid,
  subject,
  authorName: author.name,
  time: committer.time,
});

export const headOf = (repo: MockRepo): Commit => {
  const { branches, summary, commits } = repo;
  const oid = branches.local.find((branch) => branch.isHead)?.tip.oid ?? summary.branch.oid;
  return commits.find((commit) => commit.oid === oid) ?? (commits[0] as Commit);
};

/** The commit a name or an id leads to. */
export function findCommit(repo: MockRepo, revision: string): Commit {
  const { branches, tags, commits } = repo;
  if (revision === "HEAD") return headOf(repo);
  const oid =
    branches.local.find((item) => item.name === revision || item.fullName === revision)?.tip.oid ??
    branches.remote.find((item) => `${item.remote}/${item.name}` === revision || item.fullName === revision)
      ?.tip.oid ??
    tags.find((item) => item.name === revision || item.fullName === revision)?.target ??
    revision;
  const commit = commits.find((item) => item.oid === oid || (oid.length >= 4 && item.oid.startsWith(oid)));
  if (!commit) throw mockError("revisionNotFound", `fatal: not a valid object name: '${revision}'`);
  return commit;
}

/** Ids of the commits that lead to a tip, itself included. */
export function ancestors(repo: MockRepo, tip: string): Set<string> {
  const seen = new Set([tip]);
  // Children come before their parents in the list.
  for (const { oid, parents } of repo.commits) {
    if (seen.has(oid)) for (const parent of parents) seen.add(parent);
  }
  return seen;
}

/** Puts a label on a commit, taking it off any other, or removes it with null. */
export function moveLabel(repo: MockRepo, kind: RefLabel["kind"], name: string, oid: string | null): void {
  const isCurrent = kind === "localBranch" && repo.branches.local.some((it) => it.isHead && it.name === name);
  repo.commits = repo.commits.map((commit) => {
    const has = commit.refs.some((ref) => ref.kind === kind && ref.name === name);
    if (!has && commit.oid !== oid) return commit;
    const refs = commit.refs.filter((ref) => ref.kind !== kind || ref.name !== name);
    return { ...commit, refs: commit.oid === oid ? [...refs, refLabel(kind, name, isCurrent)] : refs };
  });
}

/** Moves the current branch, with HEAD, to a commit. */
export function moveHead(repoId: RepoId, commit: Commit): void {
  const repo = mockRepo(repoId);
  const current = repo.branches.local.find((branch) => branch.isHead);
  if (current) {
    current.tip = tipOf(commit);
    moveLabel(repo, "localBranch", current.name, commit.oid);
  }
  repo.summary.branch.oid = commit.oid;
}

/** Adds a commit on top of others. No branch leads to it yet. */
export function addCommit(repo: MockRepo, parents: string[], subject: string): Commit {
  const [model] = repo.commits as [Commit];
  const person = { ...model.author, name: "Robin Mercier", email: "robin@example.org" };
  const now = { ...person, time: Math.floor(Date.now() / 1000) };
  const commit: Commit = { ...model, oid: newOid(), parents, subject, author: now, committer: now, refs: [] };
  repo.commits = [commit, ...repo.commits];
  return commit;
}

/** Counts again what each branch has to push and to pull, and tells the interface. */
export function refsChanged(repoId: RepoId, ...scopes: Scope[]): void {
  const repo = mockRepo(repoId);
  const { local, remote } = repo.branches;
  for (const branch of local) {
    const { upstream } = branch;
    if (!upstream) continue;
    const tracked = remote.find((item) => item.fullName === upstream.fullName)?.tip.oid;
    Object.assign(upstream, {
      gone: tracked === undefined,
      ahead: tracked === undefined ? 0 : countOnly(repo.commits, branch.tip.oid, tracked),
      behind: tracked === undefined ? 0 : countOnly(repo.commits, tracked, branch.tip.oid),
    });
  }
  const head = local.find((branch) => branch.isHead);
  Object.assign(repo.summary.branch, {
    name: head?.name ?? null,
    upstream: head?.upstream?.name ?? null,
    upstreamGone: head?.upstream?.gone ?? false,
    ahead: head?.upstream?.ahead ?? 0,
    behind: head?.upstream?.behind ?? 0,
  });
  repo.summary.changes = repo.files.length;
  repo.summary.stashCount = repo.stashes.length;
  changed(repoId, "refs", ...scopes);
}

/** Moves or creates a tracking branch, or removes it with null. */
export function setTracking(repo: MockRepo, remote: string, name: string, oid: string | null): void {
  const list = repo.branches.remote;
  const known = list.find((branch) => branch.remote === remote && branch.name === name);
  if (oid === null) repo.branches.remote = list.filter((branch) => branch !== known);
  else if (known) known.tip = tipOf(findCommit(repo, oid));
  else {
    const fullName = `refs/remotes/${remote}/${name}`;
    list.push({ name, fullName, remote, isDefault: false, tip: tipOf(findCommit(repo, oid)) });
  }
  moveLabel(repo, "remoteBranch", `${remote}/${name}`, oid);
}

type Server = Map<string, string>;
const servers = new WeakMap<MockRepo, Map<string, Server>>();

/** The refs of a server. It is a little ahead of what was fetched: a branch appeared, another is gone. */
export function serverOf(repo: MockRepo, remote: string): Server {
  const known: Map<string, Server> = servers.get(repo) ?? new Map();
  servers.set(repo, known);
  let server = known.get(remote);
  if (!server) {
    server = new Map();
    for (const branch of repo.branches.remote) {
      if (branch.remote === remote && branch.name !== "renovate/all") {
        server.set(`refs/heads/${branch.name}`, branch.tip.oid);
      }
    }
    if (server.size > 0) {
      server.set("refs/heads/feat/status-page", (repo.commits[17] ?? (repo.commits[0] as Commit)).oid);
      // The most recent version was not pushed yet, and "stable" has moved here since.
      const [newest, ...others] = repo.tags;
      for (const tag of others) server.set(tag.fullName, tag.target);
      if (newest?.name === "stable" || others.length === 0) server.delete("refs/tags/stable");
      if (server.has("refs/tags/stable")) {
        server.set("refs/tags/stable", (repo.commits[60] ?? (repo.commits[0] as Commit)).oid);
      }
    }
    known.set(remote, server);
  }
  return server;
}
