/** What a plan makes, computed without git, to draw the result while the plan changes. Pure. */
import {
  type Commits,
  headIndex,
  isHead,
  isMeld,
  meldMessage,
  oidOf,
  type PlanItem,
  subjectOf,
} from "./plan";

export interface ResultCommit {
  /** The item that makes it. */
  id: string;
  /** Ids of other results, or `baseId`. */
  parents: string[];
  /** The commits it is made of, the first one giving its author. */
  sources: string[];
  message: string;
  subject: string;
  /** Git keeps the commit as it is, id included. */
  isUnchanged: boolean;
  isMerge: boolean;
  /** The rebase stops here, and the user can change it. */
  stops: boolean;
  /** Branches moved here. */
  branches: string[];
}

export const baseId = "base";
/** The name git gives to an empty history, when the first commit of all is rebased. */
export const newRoot = "[new root]";

export interface Result {
  /** In the order they are made. */
  commits: ResultCommit[];
  /** The last one, or `baseId` when nothing remains. */
  tip: string;
  /** Commits left out on purpose, and merges with nothing left to join. */
  dropped: string[];
  /** Commits made that nothing leads to at the end, because the merge that joined them is gone. */
  lost: string[];
}

export interface SimulateOptions {
  /** The commit everything is applied on, when it is known. Null for the start of a history. */
  onto: string | null;
  /** Options such as "sign off" make new commits even where nothing changes. */
  isForced?: boolean;
}

/** Whether `from` leads to `id`. */
function isIncluded(made: ReadonlyMap<string, ResultCommit>, id: string, from: string): boolean {
  if (id === baseId) return true;
  const seen = new Set<string>();
  const queue = [from];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    if (next === id) return true;
    if (seen.has(next)) continue;
    seen.add(next);
    queue.push(...(made.get(next)?.parents ?? []));
  }
  return false;
}

export function simulate(
  items: readonly PlanItem[],
  commits: Commits,
  { onto, isForced = false }: SimulateOptions,
): Result {
  const made = new Map<string, ResultCommit>();
  const labels = new Map<string, string>([
    ["onto", baseId],
    [newRoot, baseId],
  ]);
  const dropped: string[] = [];
  /** The id a result has in git if nothing changed up to it. */
  const originalOf = (id: string): string | null => {
    if (id === baseId) return onto;
    const commit = made.get(id);
    return commit?.isUnchanged ? (commit.sources[0] ?? null) : null;
  };
  let current = baseId;
  items.forEach((item, i) => {
    switch (item.kind) {
      case "commit":
      case "merge": {
        if (isMeld(item)) {
          const target = made.get(current);
          if (headIndex(items, i) === -1 || !target) break;
          target.sources.push(item.oid);
          target.message = meldMessage(target.message, item, commits.get(item.oid)?.message ?? "");
          target.isUnchanged = false;
          break;
        }
        if (!isHead(item)) {
          const oid = oidOf(item);
          if (oid !== null) dropped.push(oid);
          break;
        }
        const heads = item.kind === "merge" ? item.heads.map((name) => labels.get(name) ?? baseId) : [];
        const oid = oidOf(item);
        // Git makes no merge of what is already there, as when a line lost all its commits.
        if (heads.length > 0 && heads.every((head) => isIncluded(made, head, current))) {
          if (oid !== null) dropped.push(oid);
          break;
        }
        const parents = [current, ...heads];
        const original = oid === null ? undefined : commits.get(oid);
        const before = original?.commit.parents ?? [];
        const isInPlace =
          parents.length === Math.max(1, before.length) &&
          parents.every((parent, rank) => originalOf(parent) === (before[rank] ?? null));
        const message = original?.message ?? "";
        made.set(item.id, {
          id: item.id,
          parents,
          sources: oid === null ? [] : [oid],
          message,
          subject: "",
          isUnchanged: !isForced && original !== undefined && isInPlace,
          isMerge: heads.length > 0,
          stops: item.kind === "commit" && item.action === "edit",
          branches: [],
        });
        current = item.id;
        break;
      }
      case "break": {
        const commit = made.get(current);
        if (commit) commit.stops = true;
        break;
      }
      case "message": {
        break;
      }
      case "label":
        labels.set(item.name, current);
        break;
      case "reset":
        current = labels.get(item.target) ?? baseId;
        break;
      case "updateRef":
        made.get(current)?.branches.push(item.name.replace(/^refs\/heads\//, ""));
        break;
    }
  });
  // Written by hand, a message wins over all those of the group.
  for (const item of items) {
    const commit = made.get(item.id);
    if (!commit) continue;
    if (isHead(item) && item.message !== undefined) {
      if (item.message.trim() !== commit.message.trim()) commit.isUnchanged = false;
      commit.message = item.message;
    }
    commit.subject = subjectOf(commit.message);
  }
  // What was built on a commit that changed after all changes too.
  for (const commit of made.values()) {
    if (commit.parents.some((parent) => parent !== baseId && !made.get(parent)?.isUnchanged))
      commit.isUnchanged = false;
  }
  const reachable = new Set<string>();
  const queue = [current];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (reachable.has(id)) continue;
    reachable.add(id);
    queue.push(...(made.get(id)?.parents ?? []));
  }
  const all = [...made.values()];
  return {
    commits: all.filter(({ id }) => reachable.has(id)),
    tip: current,
    dropped,
    lost: all.filter(({ id }) => !reachable.has(id)).flatMap(({ sources }) => sources),
  };
}
