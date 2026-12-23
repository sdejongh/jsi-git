import i18n from "i18next";
import type { AddRemoteOptions } from "@/bindings/AddRemoteOptions";
import type { FetchOptions } from "@/bindings/FetchOptions";
import type { PushOptions } from "@/bindings/PushOptions";
import type { PushRef } from "@/bindings/PushRef";
import { confirmDestructive, formatCommand, openDialog, toast } from "@/components";
import { runOperation, undoOperation } from "@/extensions";
import { guard } from "@/extensions/actions";
import { accepted, pushCommand } from "@/extensions/push";
import { compareBranches, listBranches, listTags, toBranches } from "@/ipc/branch";
import {
  addRemoteWith,
  fetchRemote,
  getPushDestination,
  getRemoteRefs,
  listRemotes,
  pruneRemote,
  pushRefs,
  removeRemote,
  renameRemote,
  setRemoteHead,
  setRemoteRefspecs,
  setRemoteUrls,
} from "@/ipc/remote";
import { tagOid } from "@/ipc/tag";
import type { Branch, Remote, RepoId, Repository } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { FetchDialog } from "./FetchDialog";
import {
  defaultRefspec,
  type Force,
  fullDestination,
  maskUrl,
  type PushItem,
  toPushRefs,
  usualPush,
} from "./model";
import { PullDialog } from "./PullDialog";
import { PushDialog } from "./PushDialog";
import { RemoteDialog } from "./RemoteDialog";
import { RenameRemoteDialog } from "./RenameRemoteDialog";

const text = (key: string, values: Record<string, unknown> = {}) => i18n.t(`remotes:${key}`, values);
const scopes = ["refs", "config"] as ("refs" | "config")[];

const readBranches = async (repoId: RepoId): Promise<Branch[]> => toBranches(await listBranches(repoId));

// Dialogs

/** Resolves with the name of the new remote. */
export const openAdd = (repoId: RepoId) => openDialog<string>(<RemoteDialog repoId={repoId} />);
export const openEdit = (repoId: RepoId, remote: Remote) =>
  openDialog(<RemoteDialog repoId={repoId} remote={remote} />);
export const openRename = (repoId: RepoId, remote: Remote) =>
  openDialog(<RenameRemoteDialog repoId={repoId} remote={remote} />);
export const openFetch = (repoId: RepoId, remote?: string) =>
  openDialog(<FetchDialog repoId={repoId} remote={remote} />);
export const openPull = (repoId: RepoId, from?: Branch) =>
  openDialog(<PullDialog repoId={repoId} from={from?.name} />);

/** The push dialog for some branches or tags, or for the current branch. */
export async function openPush(
  repoId: RepoId,
  sources?: readonly { fullName: string; name: string; branch?: Branch }[],
  to?: Branch,
): Promise<void> {
  await guard(repoId, async () => {
    const [remotes, branches] = await Promise.all([listRemotes(repoId), readBranches(repoId)]);
    let names = remotes.map((remote) => remote.name);
    if (names.length === 0) {
      const added = await openAdd(repoId);
      if (!added) return;
      names = [added];
    }
    const current = branches.find((branch) => branch.current);
    const chosen =
      sources ?? (current ? [{ fullName: current.fullName, name: current.name, branch: current }] : []);
    const known = await Promise.all(
      chosen.map(({ branch }) =>
        !to && branch && !branch.upstreamGone ? getPushDestination(repoId, branch.name) : null,
      ),
    );
    const remote = to?.remote ?? known[0]?.remote ?? (names.includes("origin") ? "origin" : (names[0] ?? ""));
    const items = chosen.map(({ fullName, name, branch }, index): PushItem => {
      if (to || !branch) return { source: fullName, name, destination: to?.shortName ?? name };
      return usualPush(branch, remote, known[index] ?? null);
    });
    void openDialog(<PushDialog repoId={repoId} remote={remote} items={items} />);
  });
}

// Remotes

export async function fetchWith(repoId: RepoId, options: FetchOptions, command: string): Promise<boolean> {
  const fetched = await runOperation({
    repoId,
    title: options.remote ? text("fetch.running", { name: options.remote }) : text("fetch.runningAll"),
    command,
    run: (opId) => fetchRemote(repoId, opId, options),
    success: (refs) => text("fetch.done", { count: refs.length }),
  });
  return fetched !== undefined;
}

export const fetchOne = (repoId: RepoId, remote: string) =>
  fetchWith(repoId, { remote }, formatCommand("fetch", remote));

export async function add(
  repoId: RepoId,
  name: string,
  url: string,
  options: AddRemoteOptions,
): Promise<boolean> {
  const added = await runOperation({
    repoId,
    title: text("add.running", { name }),
    command: formatCommand("remote", "add", options.fetch && "--fetch", name, maskUrl(url)),
    run: async (opId) => {
      await addRemoteWith(repoId, opId, name, url, options);
      return true;
    },
    success: text("add.done", { name }),
    refresh: scopes,
  });
  return added === true;
}

export interface RemoteSettings {
  urls: string[];
  pushUrls: string[];
  fetchRefspecs: string[];
  pushRefspecs: string[];
}

const same = (a: readonly string[], b: readonly string[]) => a.join("\n") === b.join("\n");

export async function edit(repoId: RepoId, name: string, before: RemoteSettings, after: RemoteSettings) {
  const apply = async (from: RemoteSettings, to: RemoteSettings) => {
    if (!same(from.urls, to.urls) || !same(from.pushUrls, to.pushUrls)) {
      await setRemoteUrls(repoId, name, to.urls, to.pushUrls);
    }
    if (!same(from.fetchRefspecs, to.fetchRefspecs) || !same(from.pushRefspecs, to.pushRefspecs)) {
      await setRemoteRefspecs(repoId, name, to.fetchRefspecs, to.pushRefspecs);
    }
    return true;
  };
  const change = (from: RemoteSettings, to: RemoteSettings) =>
    runOperation({
      repoId,
      title: text("edit.running", { name }),
      run: () => apply(from, to),
      refresh: scopes,
    });
  if (await change(before, after)) {
    toast({
      tone: "success",
      title: text("edit.done", { name }),
      // The configuration has no restore point, but the former values are here.
      onUndo: () => void change(after, before),
    });
  }
}

export async function rename(repoId: RepoId, from: string, to: string): Promise<void> {
  const change = (old: string, name: string) =>
    runOperation({
      repoId,
      title: text("rename.running", { name: old }),
      command: formatCommand("remote", "rename", old, name),
      run: async () => {
        await renameRemote(repoId, old, name);
        return true;
      },
      refresh: scopes,
    });
  if (await change(from, to)) {
    toast({ tone: "success", title: text("rename.done", { from, to }), onUndo: () => void change(to, from) });
  }
}

/** Undo would bring the branches back, but neither the address nor the settings: it asks first. */
export async function remove(repoId: RepoId, remote: Remote): Promise<void> {
  const { name, urls } = remote;
  const branches = await readBranches(repoId);
  const tracked = branches.filter((branch) => branch.remote === name);
  const followers = branches.filter(
    (branch) => branch.remote === null && branch.upstream?.startsWith(`${name}/`),
  );
  const command = formatCommand("remote", "remove", name);
  const confirmed = await confirmDestructive({
    title: text("remove.title", { name }),
    description: text("remove.help"),
    losses: [
      { key: "url", label: urls[0] ? maskUrl(urls[0]) : name, detail: text("remove.address") },
      ...(tracked.length > 0
        ? [{ key: "branches", label: text("remove.branches", { count: tracked.length }) }]
        : []),
      ...followers.map((branch) => ({
        key: branch.fullName,
        label: branch.name,
        detail: text("remove.follows", { upstream: branch.upstream }),
      })),
    ],
    lossesTitle: text("remove.list"),
    confirmLabel: text("remove.confirm", { name }),
    command,
  });
  if (!confirmed) return;
  await runOperation({
    repoId,
    title: text("remove.running", { name }),
    command,
    run: () => removeRemote(repoId, name),
    success: text("remove.done", { name }),
    refresh: scopes,
  });
}

export async function prune(repoId: RepoId, name: string): Promise<void> {
  const result = await runOperation({
    repoId,
    title: text("prune.running", { name }),
    command: formatCommand("remote", "prune", name),
    run: async (opId) => {
      const gone = await pruneRemote(repoId, opId, name, true);
      return gone.length === 0 ? gone : pruneRemote(repoId, opId, name, false);
    },
  });
  if (!result) return;
  toast({
    tone: "success",
    title: text("prune.done", { count: result.length, name }),
    description: result.map((ref) => ref.replace("refs/remotes/", "")).join(", ") || undefined,
    onUndo: result.length > 0 ? () => void undoOperation(repoId) : undefined,
  });
}

/** `auto` asks the server which one it is. */
export async function setDefault(
  repoId: RepoId,
  remote: string,
  branch: string | null | "auto",
): Promise<void> {
  const flag = branch === "auto" ? "--auto" : (branch ?? "--delete");
  await runOperation({
    repoId,
    title: text("default.running", { name: remote }),
    command: formatCommand("remote", "set-head", remote, flag),
    run: (opId) =>
      setRemoteHead(
        repoId,
        opId,
        remote,
        branch === "auto" ? { type: "auto" } : branch ? { type: "branch", name: branch } : { type: "delete" },
      ),
    refresh: scopes,
  });
}

/** Deletes a ref that the server announced. Always asks: this repository may not even know its commits. */
export async function deleteServerRef(
  repoId: RepoId,
  remote: string,
  ref: { name: string; oid: string },
  isKnown: boolean,
): Promise<boolean> {
  const name = ref.name.replace(/^refs\/(heads|tags)\//, "");
  const refs: PushRef[] = [
    { source: null, destination: ref.name, force: { type: "withLease", expected: ref.oid } },
  ];
  const confirmed = await confirmDestructive({
    title: text("deleteRef.title", { name, remote }),
    description: text(isKnown ? "deleteRef.help" : "deleteRef.helpUnknown", { remote }),
    losses: [{ key: ref.name, label: name, detail: ref.oid.slice(0, 8) }],
    lossesTitle: text("deleteRef.list", { remote }),
    confirmLabel: text("deleteRef.confirm", { remote }),
    command: pushCommand(remote, refs),
  });
  if (!confirmed) return false;
  const result = await runOperation({
    repoId,
    title: text("deleteRef.running", { name, remote }),
    command: pushCommand(remote, refs),
    run: async (opId) => accepted(await pushRefs(repoId, opId, remote, refs, {}, true)),
    success: text("deleteRef.done", { name, remote }),
  });
  return result !== undefined;
}

// Push

export interface PlannedItem extends PushItem {
  /** Where the branch of the server was, according to what is on screen. */
  seen?: string;
}

export interface PushPlan {
  remote: string;
  items: readonly PlannedItem[];
  force: Force;
  options: PushOptions;
}

interface Loss {
  key: string;
  label: string;
  detail?: string;
}

const shown = 20;

/** The commits of `oid` that the pushed branch does not have. Throws if this repository never got them. */
async function lossesOf(repoId: RepoId, item: PushItem, oid: string): Promise<Loss[]> {
  const { onlyLeft, leftTotal } = await compareBranches(repoId, oid, item.source);
  const losses: Loss[] = onlyLeft.slice(0, shown).map((commit) => ({
    key: `${item.source} ${commit.oid}`,
    label: commit.subject,
    detail: `${commit.authorName}, ${commit.oid.slice(0, 8)}`,
  }));
  const rest = leftTotal - losses.length;
  if (rest > 0) losses.push({ key: `${item.source} rest`, label: text("push.moreLost", { count: rest }) });
  return losses;
}

interface Consequences {
  losses: Loss[];
  /** Those whose place on the server loses commits. */
  losers: Set<PushItem>;
  /** The server has commits that were never fetched, so nobody here can say what they are. */
  hasUnseen: boolean;
}

/** With a lease, only what is on screen can be lost. Without one it is whatever is there, so ask. */
async function consequencesOf(repoId: RepoId, plan: PushPlan): Promise<Consequences | undefined> {
  const { remote, items, force } = plan;
  const result: Consequences = { losses: [], losers: new Set(), hasUnseen: false };
  if (force === "no") return result;
  const server =
    force === "yes"
      ? await runOperation({
          repoId,
          title: text("server.asking", { name: remote }),
          command: formatCommand("ls-remote", remote),
          run: (opId) => getRemoteRefs(repoId, opId, { type: "name", name: remote }),
        })
      : null;
  if (server === undefined) return undefined;
  const tags = await listTags(repoId);
  for (const item of items) {
    const destination = fullDestination(item);
    const oid = server ? server.refs.find((ref) => ref.name === destination)?.oid : item.seen;
    if (!oid || tags.some((tag) => tag.fullName === item.source && tagOid(tag) === oid)) continue;
    const name = destination.replace(/^refs\/(heads|tags)\//, "");
    const short = oid.slice(0, 8);
    if (item.source.startsWith("refs/tags/")) {
      result.losses.push({ key: destination, label: name, detail: text("push.movedTag", { oid: short }) });
      continue;
    }
    try {
      const losses = await lossesOf(repoId, item, oid);
      result.losses.push(...losses);
      if (losses.length > 0) result.losers.add(item);
    } catch {
      result.hasUnseen = true;
      result.losers.add(item);
      result.losses.push({ key: destination, label: name, detail: text("push.unseen", { oid: short }) });
    }
  }
  return result;
}

/** Runs a push. One that takes commits away from the server says which ones, and asks first. */
export async function push(repoId: RepoId, plan: PushPlan): Promise<boolean> {
  const { remote, items, force, options } = plan;
  const consequences = await consequencesOf(repoId, plan);
  if (!consequences) return false;
  const { losses, losers, hasUnseen } = consequences;
  const refs = toPushRefs(items, force, (item) => losers.has(item));
  // The backend wants a yes for these: the question below, or the choice not to be asked.
  const isForced = refs.some((ref) => ref.force !== undefined);
  const names = items.map((item) => item.name).join(", ");
  const command = pushCommand(remote, refs, options);
  // A lease only loses what the dialog has shown: people who know can turn the question off.
  const mustAsk = losses.length > 0 && (force === "yes" || useSettings.getState().confirmations.forcePush);
  if (mustAsk) {
    const confirmed = await confirmDestructive({
      title: text("push.forceTitle", { names, remote }),
      description: text(force === "yes" ? "push.forceHelp" : "push.leaseHelp", { remote }),
      losses,
      lossesTitle: text("push.lost", { remote }),
      confirmLabel: text("push.forceConfirm"),
      command,
      acknowledge: hasUnseen ? text("push.acknowledge") : undefined,
    });
    if (!confirmed) return false;
  }
  const result = await runOperation({
    repoId,
    title: text("push.running", { names, remote }),
    command,
    run: async (opId) => accepted(await pushRefs(repoId, opId, remote, refs, options, isForced)),
    success: ({ refs: pushed }) =>
      pushed.length > 0 && pushed.every((ref) => ref.status === "upToDate")
        ? text("push.nothing", { remote })
        : text("push.done", { names: names || text("push.tags"), remote }),
  });
  return result !== undefined;
}

export const isUsualRefspec = (remote: Remote) => same(remote.fetchRefspecs, [defaultRefspec(remote.name)]);

export const canPush = (repo: Repository) => repo.headSha !== null;
