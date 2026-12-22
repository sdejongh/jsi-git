/** What a push, a fetch or a connection would do, from data already read. Pure, so it can be tested. */
import type { AdvertisedRef } from "@/bindings/AdvertisedRef";
import type { BranchComparison } from "@/bindings/BranchComparison";
import type { PushDestination } from "@/bindings/PushDestination";
import type { PushForce } from "@/bindings/PushForce";
import type { PushRef } from "@/bindings/PushRef";
import { tagOid } from "@/ipc/tag";
import type { Branch, Tag } from "@/ipc/types";

/** One line of the push dialog: what goes where. */
export interface PushItem {
  /** Full name of a local branch or a tag. */
  source: string;
  name: string;
  /** As typed: `main`, or a full name. */
  destination: string;
  /** It follows the branch it was started from, and should follow its own place once it has one. */
  startsFollowing?: boolean;
}

export const fullDestination = ({ source, destination }: PushItem): string => {
  const name = destination.trim();
  if (name.startsWith("refs/")) return name;
  return source.startsWith("refs/tags/") ? `refs/tags/${name}` : `refs/heads/${name}`;
};

/** The local copy of a branch of the server, as of the last fetch. */
export function trackingOf(item: PushItem, remote: string, branches: readonly Branch[]): Branch | undefined {
  const destination = fullDestination(item);
  return branches.find((it) => it.remote === remote && `refs/heads/${it.shortName}` === destination);
}

/**
 * Where a branch goes when nothing else is said: where git is configured to push it, or else the same name.
 * Never just the branch it follows, which can be the one it was started from.
 */
export function usualPush(branch: Branch, remote: string, known: PushDestination | null): PushItem {
  const own = known?.remote === remote ? known : null;
  const destination = own?.destination.replace(/^refs\/heads\//, "") ?? branch.shortName;
  const isPlaced = own?.isConfigured === true || branch.upstream === `${remote}/${destination}`;
  return {
    source: branch.fullName,
    name: branch.name,
    destination,
    ...(!isPlaced && branch.upstream?.startsWith(`${remote}/`) && { startsFollowing: true }),
  };
}

export type PushEffect =
  | { type: "unknown" }
  /** The server does not have it, as far as we know. */
  | { type: "new" }
  | { type: "same" }
  | { type: "send"; count: number }
  /** The server has commits that this branch does not have: a plain push is refused. */
  | { type: "diverged"; count: number; lost: number };

export function effectOf(
  tracking: Branch | undefined,
  comparison: BranchComparison | undefined,
  isTag = false,
): PushEffect {
  if (isTag || !tracking) return { type: "new" };
  if (!comparison) return { type: "unknown" };
  const { leftTotal: lost, rightTotal: count } = comparison;
  if (lost > 0) return { type: "diverged", count, lost };
  return count === 0 ? { type: "same" } : { type: "send", count };
}

export type Force = "no" | "withLease" | "yes";

/**
 * The refs to give to git. A lease names the commit that is on screen: the server refuses if it has another
 * one, so nothing can be lost that was not shown. Refs that lose nothing are pushed without force.
 */
export function toPushRefs(
  items: readonly (PushItem & { seen?: string })[],
  force: Force,
  losesCommits: (item: PushItem) => boolean,
): PushRef[] {
  return items.map((item) => {
    const ref = { source: item.source, destination: fullDestination(item) };
    if (force === "yes") return { ...ref, force: { type: "yes" } satisfies PushForce };
    if (force === "withLease" && item.seen && losesCommits(item)) {
      return { ...ref, force: { type: "withLease", expected: item.seen } satisfies PushForce };
    }
    return ref;
  });
}

export interface ServerChange {
  kind: "new" | "moved" | "gone" | "newTag" | "movedTag";
  name: string;
  fullName: string;
}

/** What differs between the server and what the last fetch brought. */
export function serverChanges(
  refs: readonly AdvertisedRef[],
  remote: string,
  branches: readonly Branch[],
  tags: readonly Tag[],
): ServerChange[] {
  const changes: ServerChange[] = [];
  const tracked = branches.filter((branch) => branch.remote === remote);
  const onServer = new Set(refs.map((ref) => ref.name));
  for (const { name: fullName, oid } of refs) {
    const [, kind, name = ""] = /^refs\/(heads|tags)\/(.*)$/.exec(fullName) ?? [];
    if (kind === "heads") {
      const known = tracked.find((branch) => branch.shortName === name);
      if (!known) changes.push({ kind: "new", name, fullName });
      else if (known.sha !== oid) changes.push({ kind: "moved", name, fullName });
    } else if (kind === "tags") {
      const known = tags.find((tag) => tag.name === name);
      if (!known) changes.push({ kind: "newTag", name, fullName });
      else if (tagOid(known) !== oid) changes.push({ kind: "movedTag", name, fullName });
    }
  }
  for (const { shortName: name } of tracked) {
    const fullName = `refs/heads/${name}`;
    if (!onServer.has(fullName)) changes.push({ kind: "gone", name, fullName });
  }
  return changes;
}

const credentials = /^(\w+:\/\/[^/@:]*):[^/@]+@/;
/** Git would keep such a password in clear in its configuration. */
export const hasPassword = (url: string) => credentials.test(url.trim());
export const maskUrl = (url: string) => url.replace(credentials, "$1:•••@");

export const toLines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

export const defaultRefspec = (name: string) => `+refs/heads/*:refs/remotes/${name}/*`;

/** The rules git has for branches apply, because the name starts that of the tracking branches. */
export const isRemoteName = (name: string) =>
  name !== "" && !/[\s~^:?*[\\]|\.\.|\/\/|@\{|\.lock$|^[-./]|[./]$/.test(name);
