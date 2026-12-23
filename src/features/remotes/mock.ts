import type { AddRemoteOptions } from "@/bindings/AddRemoteOptions";
import type { ConfigEntry } from "@/bindings/ConfigEntry";
import type { FetchedRef } from "@/bindings/FetchedRef";
import type { FetchOptions } from "@/bindings/FetchOptions";
import type { PullOptions } from "@/bindings/PullOptions";
import type { PullResult } from "@/bindings/PullResult";
import type { PushDestination } from "@/bindings/PushDestination";
import type { PushedRef } from "@/bindings/PushedRef";
import type { PushOptions } from "@/bindings/PushOptions";
import type { PushRef } from "@/bindings/PushRef";
import type { PushResult } from "@/bindings/PushResult";
import type { PushStatus } from "@/bindings/PushStatus";
import type { RemoteHead } from "@/bindings/RemoteHead";
import type { RemoteRefs } from "@/bindings/RemoteRefs";
import type { RemoteSource } from "@/bindings/RemoteSource";
import {
  asOperation,
  changed,
  logCommand,
  type MockHandlers,
  mockError,
  mockRepo,
  pause,
  playProgress,
} from "@/ipc/mock";
import type { MockRepo } from "@/ipc/mock/data";
import {
  addCommit,
  ancestors,
  findCommit,
  headOf,
  moveHead,
  refsChanged,
  serverOf,
  setTracking,
} from "@/ipc/mock/refs";
import { restorePoint } from "@/ipc/mock/worktree";
import type { Remote, RepoId } from "@/ipc/types";

type Repo = { repoId: RepoId };
type Named = Repo & { name: string };

const pushRefspecs = new WeakMap<Remote, string[]>();

function remoteOf(repo: MockRepo, name: string): Remote {
  const remote = repo.remotes.find((item) => item.name === name);
  if (!remote) throw mockError("remoteNotFound", `fatal: '${name}' does not appear to be a git repository`);
  return remote;
}

/** An address with "offline" cannot be reached. */
function connect(url: string): void {
  if (!url.includes("offline")) return;
  throw mockError("network", `fatal: unable to access '${url}': Could not resolve host`);
}

function fetchOne(repo: MockRepo, remote: Remote, options: FetchOptions): FetchedRef[] {
  connect(remote.urls[0] ?? "");
  const server = serverOf(repo, remote.name);
  const fetched: FetchedRef[] = [];
  const tracked = repo.branches.remote.filter((branch) => branch.remote === remote.name);
  for (const [name, oid] of server) {
    const [, kind, short = ""] = /^refs\/(heads|tags)\/(.*)$/.exec(name) ?? [];
    if (kind === "heads") {
      const old = tracked.find((branch) => branch.name === short)?.tip.oid ?? null;
      if (old === oid) continue;
      setTracking(repo, remote.name, short, oid);
      fetched.push({ name: `refs/remotes/${remote.name}/${short}`, oldOid: old, newOid: oid });
    }
  }
  if (options.prune) {
    for (const branch of tracked) {
      if (server.has(`refs/heads/${branch.name}`)) continue;
      setTracking(repo, remote.name, branch.name, null);
      fetched.push({ name: branch.fullName, oldOid: branch.tip.oid, newOid: null });
    }
  }
  return fetched;
}

async function fetch({
  repoId,
  options,
  opId,
}: Repo & { options: FetchOptions | null; opId: string }): Promise<FetchedRef[]> {
  const repo = mockRepo(repoId);
  await playProgress(opId, repoId, ["Counting objects", "Receiving objects"]);
  logCommand(repoId, ["fetch", "--progress", options?.remote ?? "--all"], { durationMs: 1612 });
  const remotes = options?.remote ? [remoteOf(repo, options.remote)] : repo.remotes;
  const fetched = remotes.flatMap((remote) => fetchOne(repo, remote, options ?? {}));
  repo.summary.lastFetchedAt = Date.now();
  refsChanged(repoId);
  return fetched;
}

async function pull({
  repoId,
  options,
  opId,
}: Repo & { options: PullOptions | null; opId: string }): Promise<PullResult> {
  const repo = mockRepo(repoId);
  const { upstream } = repo.summary.branch;
  await playProgress(opId, repoId, ["Receiving objects", "Updating files"]);
  const name = options?.branch ? `${options.remote}/${options.branch}` : upstream;
  if (!name) throw mockError("noUpstream", "There is no tracking information for the current branch.");
  const head = headOf(repo);
  const tip = findCommit(repo, name);
  const ahead = !ancestors(repo, tip.oid).has(head.oid);
  const behind = !ancestors(repo, head.oid).has(tip.oid);
  const mode = options?.mode;
  const args = ["pull", "--progress", ...(options?.remote ? [options.remote, options.branch ?? ""] : [])];
  if (ahead && behind && (!mode || mode === "fastForwardOnly")) {
    const error = mockError(
      "divergentBranches",
      "fatal: Need to specify how to reconcile divergent branches.",
    );
    logCommand(repoId, args, { durationMs: 900, error });
    throw error;
  }
  logCommand(repoId, args, { durationMs: 1840 });
  repo.summary.lastFetchedAt = Date.now();
  if (!behind) {
    refsChanged(repoId);
    return { outcome: { type: "upToDate" }, oldOid: head.oid, newOid: head.oid, autostashConflicts: [] };
  }
  restorePoint(repoId, "pull", repo.summary.branch.name);
  const isRebase = mode === "rebase" || mode === "rebaseMerges";
  let next = tip;
  if (ahead && isRebase) {
    const known = ancestors(repo, tip.oid);
    const own = ancestors(repo, head.oid);
    const moved = repo.commits.filter((commit) => own.has(commit.oid) && !known.has(commit.oid));
    for (const commit of moved.reverse()) next = addCommit(repo, [next.oid], commit.subject);
  } else if (ahead || mode === "mergeCommit") {
    next = addCommit(repo, [head.oid, tip.oid], `Merge remote-tracking branch '${name}'`);
  }
  moveHead(repoId, next);
  refsChanged(repoId, "status");
  const type = !ahead ? "fastForwarded" : isRebase ? "rebased" : "merged";
  return { outcome: { type }, oldOid: head.oid, newOid: next.oid, autostashConflicts: [] };
}

const refusedAs: Partial<Record<PushStatus, string>> = {
  nonFastForward: "[rejected] (non-fast-forward)",
  leaseRejected: "[rejected] (stale info)",
  alreadyExists: "[rejected] (already exists)",
};

/** What the server answers for one ref. */
function decide(repo: MockRepo, server: Map<string, string>, ref: PushRef): PushStatus {
  const { source, destination, force } = ref;
  const old = server.get(destination);
  if (force?.type === "withLease" && force.expected !== (old ?? "")) return "leaseRejected";
  if (source === null) return old === undefined ? "rejected" : "deleted";
  const { oid } = findCommit(repo, source);
  if (old === undefined) return "created";
  if (old === oid) return "upToDate";
  if (ancestors(repo, oid).has(old)) return "fastForwarded";
  if (force && force.type !== "no") return "forced";
  return destination.startsWith("refs/tags/") ? "alreadyExists" : "nonFastForward";
}

async function push(
  args: Repo & {
    remote: string;
    refs: PushRef[];
    options: PushOptions | null;
    confirmed?: boolean;
    opId: string;
  },
): Promise<PushResult> {
  const { repoId, remote, options, confirmed, opId } = args;
  const loses = args.refs.some(({ source, force }) => source === null || (force && force.type !== "no"));
  if (loses && !options?.dryRun && !confirmed) {
    throw mockError("confirmationRequired", "overwriting or deleting what is on the server cannot be undone");
  }
  const repo = mockRepo(repoId);
  const url = remoteOf(repo, remote).urls[0] ?? remote;
  connect(url);
  const refs = [...args.refs];
  if (options?.tags === "all") {
    refs.push(...repo.tags.map(({ fullName }) => ({ source: fullName, destination: fullName })));
  }
  const server = serverOf(repo, remote);
  const results = refs.map((ref) => ({ ref, status: decide(repo, server, ref) }));
  const success = results.every(({ status }) => !refusedAs[status] && status !== "rejected");
  const pushed = results.map(({ ref, status }): PushedRef => {
    const summary = refusedAs[status] ?? (status === "created" ? "[new branch]" : "a81f0c2..3f1c9a2");
    return { url, source: ref.source, destination: ref.destination, status, summary };
  });
  if (options?.dryRun) return { success, refs: pushed, messages: "" };
  await playProgress(opId, repoId, ["Writing objects"], success ? 1500 : 500);
  const command = ["push", "--porcelain", ...(options?.setUpstream ? ["--set-upstream"] : []), remote];
  const names = refs.map(({ source, destination }) => `${source ?? ""}:${destination}`);
  const messages = success ? "" : `error: failed to push some refs to '${remote}'`;
  logCommand(repoId, [...command, ...names], {
    durationMs: 1530,
    error: success ? undefined : mockError("nonFastForward", messages),
  });
  for (const { ref, status } of results) {
    if (refusedAs[status] || status === "rejected" || (options?.atomic && !success)) continue;
    const branch = /^refs\/heads\/(.*)$/.exec(ref.destination)?.[1];
    if (ref.source === null) {
      server.delete(ref.destination);
      if (branch) setTracking(repo, remote, branch, null);
      continue;
    }
    const { oid } = findCommit(repo, ref.source);
    server.set(ref.destination, oid);
    if (!branch) continue;
    setTracking(repo, remote, branch, oid);
    const local = repo.branches.local.find(
      (item) => item.fullName === ref.source || item.name === ref.source,
    );
    if (options?.setUpstream && local) {
      const fullName = `refs/remotes/${remote}/${branch}`;
      local.upstream = { name: `${remote}/${branch}`, fullName, remote, gone: false, ahead: 0, behind: 0 };
    }
  }
  refsChanged(repoId);
  return { success, refs: pushed, messages };
}

function serverRefs(repo: MockRepo, source: RemoteSource): RemoteRefs {
  if (source.type === "url") {
    connect(source.url);
    return { defaultBranch: "refs/heads/main", refs: [] };
  }
  const remote = remoteOf(repo, source.name);
  connect(remote.urls[0] ?? "");
  const refs = [...serverOf(repo, source.name)].map(([name, oid]) => {
    const tag = repo.tags.find((item) => item.fullName === name && item.target === oid);
    return tag?.annotation ? { name, oid: tag.annotation.oid, peeled: oid } : { name, oid, peeled: null };
  });
  return { defaultBranch: refs.length > 0 ? "refs/heads/main" : null, refs };
}

function setHead({ repoId, name, head }: Named & { head: RemoteHead }): void {
  const chosen = head.type === "auto" ? "main" : head.type === "branch" ? head.name : null;
  for (const branch of mockRepo(repoId).branches.remote) {
    if (branch.remote === name) branch.isDefault = branch.name === chosen;
  }
  logCommand(repoId, ["remote", "set-head", name, head.type === "branch" ? head.name : `--${head.type}`]);
  refsChanged(repoId, "config");
}

async function prune({ repoId, name, dryRun }: Named & { dryRun: boolean }): Promise<string[]> {
  const repo = mockRepo(repoId);
  connect(remoteOf(repo, name).urls[0] ?? "");
  await pause(300);
  const server = serverOf(repo, name);
  const gone = repo.branches.remote.filter(
    (branch) => branch.remote === name && !server.has(`refs/heads/${branch.name}`),
  );
  if (!dryRun && gone.length > 0) {
    restorePoint(repoId, "remotePrune", name);
    for (const branch of gone) setTracking(repo, name, branch.name, null);
    logCommand(repoId, ["remote", "prune", name]);
    refsChanged(repoId);
  }
  return gone.map((branch) => branch.fullName);
}

export const mockHandlers: MockHandlers = {
  remote_add: async ({ repoId, name, url, options }: Named & { url: string; options?: AddRemoteOptions }) => {
    const repo = mockRepo(repoId);
    if (repo.remotes.some((remote) => remote.name === name)) {
      throw mockError("alreadyExists", `error: remote ${name} already exists.`);
    }
    if (options?.fetch) connect(url);
    repo.remotes.push({
      name,
      urls: [url],
      pushUrls: [],
      fetchRefspecs: [`+refs/heads/*:refs/remotes/${name}/*`],
    });
    logCommand(repoId, ["remote", "add", ...(options?.fetch ? ["-f"] : []), name, url]);
    refsChanged(repoId, "config");
  },
  remote_rename: ({ repoId, from, to }: Repo & { from: string; to: string }) => {
    const repo = mockRepo(repoId);
    const remote = remoteOf(repo, from);
    if (repo.remotes.some((item) => item.name === to)) {
      throw mockError("alreadyExists", `error: remote ${to} already exists.`);
    }
    remote.name = to;
    remote.fetchRefspecs = remote.fetchRefspecs.map((it) => it.replace(`/${from}/`, `/${to}/`));
    for (const { name, tip } of repo.branches.remote.filter((branch) => branch.remote === from)) {
      setTracking(repo, from, name, null);
      setTracking(repo, to, name, tip.oid);
    }
    for (const { name, upstream } of repo.branches.local) {
      if (upstream?.remote !== from) continue;
      const short = upstream.name.slice(from.length + 1) || name;
      Object.assign(upstream, {
        remote: to,
        name: `${to}/${short}`,
        fullName: `refs/remotes/${to}/${short}`,
      });
    }
    logCommand(repoId, ["remote", "rename", from, to]);
    refsChanged(repoId, "config");
  },
  remote_remove: ({ repoId, name }: Named) => {
    const repo = mockRepo(repoId);
    remoteOf(repo, name);
    restorePoint(repoId, "remoteRemove", name);
    repo.remotes = repo.remotes.filter((remote) => remote.name !== name);
    for (const branch of repo.branches.remote.filter((item) => item.remote === name)) {
      setTracking(repo, name, branch.name, null);
    }
    for (const branch of repo.branches.local) if (branch.upstream?.remote === name) branch.upstream = null;
    logCommand(repoId, ["remote", "remove", name]);
    refsChanged(repoId, "config");
  },
  remote_set_urls: ({
    repoId,
    name,
    fetch: urls,
    push: pushUrls,
  }: Named & Record<"fetch" | "push", string[]>) => {
    Object.assign(remoteOf(mockRepo(repoId), name), { urls, pushUrls });
    logCommand(repoId, ["remote", "set-url", name, urls[0] ?? ""]);
    changed(repoId, "config");
  },
  remote_set_refspecs: ({
    repoId,
    name,
    fetch: specs,
    push: own,
  }: Named & Record<"fetch" | "push", string[]>) => {
    const remote = remoteOf(mockRepo(repoId), name);
    remote.fetchRefspecs = specs;
    pushRefspecs.set(remote, own);
    changed(repoId, "config");
  },
  remote_set_head: setHead,
  remote_prune: prune,
  remote_fetch: asOperation("remote_fetch", fetch),
  remote_pull: asOperation("remote_pull", pull),
  remote_push_destination: ({ repoId, branch }: Repo & { branch: string }): PushDestination | null => {
    const { upstream } = mockRepo(repoId).branches.local.find((item) => item.name === branch) ?? {};
    if (!upstream) return null;
    return {
      remote: upstream.remote ?? "origin",
      // With `push.default = simple`, only a branch of the same name.
      destination: `refs/heads/${branch}`,
      isConfigured: upstream.name === `${upstream.remote ?? "origin"}/${branch}`,
    };
  },
  remote_push: asOperation("remote_push", push),
  remote_refs: async ({ repoId, source }: Repo & { source: RemoteSource }) => {
    await pause(350);
    return serverRefs(mockRepo(repoId), source);
  },
  /** Only the setting that `remote_list` does not give. */
  config_get_all: ({ repoId, key }: Repo & { key: string }): ConfigEntry[] => {
    const name = /^remote\.(.*)\.push$/.exec(key)?.[1];
    const remote = mockRepo(repoId).remotes.find((item) => item.name === name);
    const values = (remote && pushRefspecs.get(remote)) ?? [];
    return values.map((value) => ({
      key,
      value,
      scope: "local",
      origin: ".git/config",
      isMasked: false,
      runsProgram: false,
    }));
  },
};
