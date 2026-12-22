/**
 * The plan of an interactive rebase as people edit it. Pure, so that every order can be tested.
 *
 * It differs from the list of git in two ways. A message belongs to the commit that will exist, whatever
 * the number of commits melded into it, so it stays right when they move. And commits to meld always come
 * right after the one that receives them, as git places them itself.
 */
import type { RebaseCommit } from "@/bindings/RebaseCommit";
import type { RebaseStep } from "@/bindings/RebaseStep";

interface Base {
  /** Stable while the item moves. */
  id: string;
}
export interface CommitItem extends Base {
  kind: "commit";
  oid: string;
  action: "pick" | "edit" | "squash" | "fixup" | "drop";
  /** The whole message of the resulting commit, when it was changed. On the commit that receives the others. */
  message?: string;
  /** For a fixup: takes the message of this commit instead of the one before. */
  useMessage?: boolean;
}
export interface MergeItem extends Base {
  kind: "merge";
  oid: string | null;
  heads: string[];
  message?: string;
  dropped: boolean;
}
export type PlanItem =
  | CommitItem
  | MergeItem
  | (Base & { kind: "exec"; command: string })
  | (Base & { kind: "break" })
  /** Of a rebase in progress: completes a commit that is already made. */
  | (Base & { kind: "message"; message: string })
  | (Base & { kind: "label"; name: string })
  | (Base & { kind: "reset"; target: string })
  | (Base & { kind: "updateRef"; name: string });

/** What people choose for a commit. "reword" is a pick with another message. */
export type CommitAction = CommitItem["action"] | "reword";

export type Commits = ReadonlyMap<string, RebaseCommit>;
export const byOid = (commits: readonly RebaseCommit[]): Commits =>
  new Map(commits.map((item) => [item.commit.oid, item]));

let count = 0;
const newId = () => `step-${++count}`;

export type MeldItem = CommitItem & { action: "squash" | "fixup" };
export const isMeld = (item: PlanItem | undefined): item is MeldItem =>
  item?.kind === "commit" && (item.action === "squash" || item.action === "fixup");
/** Makes a commit that others can be melded into. */
export const isHead = (item: PlanItem | undefined): item is CommitItem | MergeItem =>
  (item?.kind === "commit" && (item.action === "pick" || item.action === "edit")) ||
  (item?.kind === "merge" && !item.dropped);
export const isMovable = (item: PlanItem): boolean =>
  item.kind === "commit" || item.kind === "merge" || item.kind === "exec" || item.kind === "break";
export const oidOf = (item: PlanItem): string | null =>
  item.kind === "commit" || item.kind === "merge" ? item.oid : null;
export const actionOf = (item: CommitItem): CommitAction =>
  item.action === "pick" && item.message !== undefined ? "reword" : item.action;

/* --------------------------------------------------------------- messages */

const automatic = ["squash! ", "fixup! ", "amend! "];
export const isAutomatic = (message: string) => automatic.some((prefix) => message.startsWith(prefix));
const bodyOf = (message: string) => {
  const end = message.indexOf("\n");
  return end === -1 ? "" : message.slice(end + 1);
};
export const subjectOf = (message: string) => message.trimStart().split("\n", 1)[0] ?? "";

/** The messages one after the other, as git-core writes them for a squash. */
export function joinMessages(first: string, second: string): string {
  const added = (isAutomatic(second) ? bodyOf(second) : second).trim();
  return added === "" ? first.trimEnd() : `${first.trimEnd()}\n\n${added}`;
}

/** The message after melding a commit whose own message is `own`. */
export function meldMessage(before: string, item: CommitItem, own: string): string {
  if (item.message !== undefined) return item.message;
  if (item.action === "squash") return joinMessages(before, own);
  if (!item.useMessage) return before;
  return own.startsWith("amend! ") ? bodyOf(own).trim() : own;
}

/* --------------------------------------------------------- groups of commits */

/** The commits melded into the one at `index`. */
export function meldsAfter(items: readonly PlanItem[], index: number): CommitItem[] {
  const melds: CommitItem[] = [];
  for (let i = index + 1; i < items.length; i++) {
    const item = items[i] as PlanItem;
    if (isMeld(item)) melds.push(item);
    else if (isHead(item) || item.kind === "reset") break;
  }
  return melds;
}

/** The commit that receives the one at `index`, or -1. Itself when it is not melded. */
export function headIndex(items: readonly PlanItem[], index: number): number {
  for (let i = index; i >= 0; i--) {
    const item = items[i] as PlanItem;
    if (isHead(item)) return i;
    if (item.kind === "reset") return -1;
  }
  return -1;
}

/** The message a group ends up with if nobody writes another. */
export function defaultMessage(items: readonly PlanItem[], index: number, commits: Commits): string {
  const own = (oid: string | null) => (oid === null ? "" : (commits.get(oid)?.message ?? ""));
  const head = items[index] as PlanItem;
  return meldsAfter(items, index).reduce(
    (message, meld) => meldMessage(message, meld, own(meld.oid)),
    own(oidOf(head)),
  );
}

/** Puts commits to meld right after what receives them, before the labels and commands that follow it. */
function normalize(items: PlanItem[]): PlanItem[] {
  const ordered: PlanItem[] = [];
  for (const item of items) {
    if (!isMeld(item)) {
      ordered.push(item);
      continue;
    }
    let at = ordered.length;
    while (at > 0 && ["exec", "break", "label", "updateRef"].includes((ordered[at - 1] as PlanItem).kind))
      at--;
    const before = ordered[at - 1];
    const found = before?.kind === "commit" || before?.kind === "merge" || before?.kind === "message";
    ordered.splice(found ? at : ordered.length, 0, item);
  }
  return ordered;
}

/* ------------------------------------------------------- from and to git */

export function toItems(steps: readonly RebaseStep[], list: readonly RebaseCommit[]): PlanItem[] {
  // A rebase started in a terminal can use short ids.
  const full = (id: string) => list.find(({ commit }) => commit.oid.startsWith(id))?.commit.oid ?? id;
  const items: PlanItem[] = [];
  const touched = new Set<string>();
  for (const step of steps) {
    const id = newId();
    switch (step.type) {
      case "pick":
      case "edit":
      case "drop":
        items.push({ id, kind: "commit", oid: full(step.commit), action: step.type });
        break;
      case "reword": {
        const oid = full(step.commit);
        const original = list.find(({ commit }) => commit.oid === oid)?.message ?? "";
        items.push({ id, kind: "commit", oid, action: "pick", message: step.message ?? original });
        break;
      }
      case "squash":
        items.push({
          id,
          kind: "commit",
          oid: full(step.commit),
          action: "squash",
          ...(step.message === undefined ? {} : { message: step.message }),
        });
        break;
      case "fixup":
        items.push({
          id,
          kind: "commit",
          oid: full(step.commit),
          action: "fixup",
          useMessage: step.useMessage,
        });
        break;
      case "merge":
        items.push({
          id,
          kind: "merge",
          oid: step.commit === undefined ? null : full(step.commit),
          heads: step.heads,
          dropped: false,
          ...(step.message === undefined ? {} : { message: step.message }),
        });
        break;
      case "message": {
        const last = items.findLast((item) => isHead(item) || isMeld(item));
        if (!last) items.push({ id, kind: "message", message: step.message });
        else (last as CommitItem).message = step.message;
        break;
      }
      case "exec":
        items.push({ id, kind: "exec", command: step.command });
        break;
      case "break":
        items.push({ id, kind: "break" });
        break;
      case "label":
        items.push({ id, kind: "label", name: step.name });
        break;
      case "reset":
        items.push({ id, kind: "reset", target: step.target });
        break;
      case "updateRef":
        items.push({ id, kind: "updateRef", name: step.name });
        break;
    }
    const added = items.at(-1);
    if (added && "message" in added) touched.add(added.id);
  }
  // Each message moves to the commit that receives the others.
  const commits = byOid(list);
  items.forEach((head, i) => {
    if (!isHead(head)) return;
    const melds = meldsAfter(items, i);
    if (melds.length === 0 || ![head, ...melds].some((item) => touched.has(item.id))) return;
    const own = (item: PlanItem) => commits.get(oidOf(item) ?? "")?.message ?? "";
    head.message = melds.reduce(
      (message, meld) => meldMessage(message, meld, own(meld)),
      head.message ?? own(head),
    );
    for (const meld of melds) delete meld.message;
  });
  return simplify(normalize(items));
}

/** Without a merge, the labels git writes lead nowhere: a plain list says the same. */
function simplify(items: PlanItem[]): PlanItem[] {
  if (items.some((item) => item.kind === "merge")) return items;
  const resets = items.filter((item) => item.kind === "reset");
  if (resets.some((item) => item.target !== "onto")) return items;
  const firstCommit = items.findIndex((item) => item.kind === "commit");
  if (resets.some((item) => items.indexOf(item) > firstCommit)) return items;
  return items.filter((item) => item.kind !== "label" && item.kind !== "reset");
}

/** Forgets the messages that are what git would write anyway: rewording makes a new commit. */
const withoutSameMessages = (items: readonly PlanItem[], commits: Commits): PlanItem[] =>
  items.map((item, i) => {
    if (!isHead(item) || item.message?.trim() !== defaultMessage(items, i, commits).trim()) return item;
    const { message: _, ...rest } = item;
    return rest;
  });

export function toSteps(plan: readonly PlanItem[], commits: Commits): RebaseStep[] {
  const items = withoutSameMessages(plan, commits);
  /** Messages that the last melded commit carries. */
  const carried = new Map<string, string>();
  items.forEach((item, i) => {
    if (!isHead(item) || item.message === undefined) return;
    const last = meldsAfter(items, i).at(-1);
    if (last) carried.set(last.id, item.message);
  });
  return items.flatMap((item, i) => {
    const isAlone = isHead(item) && meldsAfter(items, i).length === 0;
    return toStep(item, isAlone, carried.get(item.id)) ?? [];
  });
}

/** One line for git. `carried` is the message of the whole group, on its last commit. */
function toStep(item: PlanItem, isAlone: boolean, carried: string | undefined): RebaseStep | null {
  switch (item.kind) {
    case "commit": {
      const { oid: commit, action, message } = item;
      if (action === "squash" || action === "fixup") {
        const whole = carried ?? message;
        if (whole !== undefined) return { type: "squash", commit, message: whole };
        return action === "squash"
          ? { type: "squash", commit }
          : { type: "fixup", commit, useMessage: item.useMessage ?? false };
      }
      if (action === "pick" && message !== undefined && isAlone) return { type: "reword", commit, message };
      return { type: action, commit };
    }
    case "merge": {
      if (item.dropped) return item.oid === null ? null : { type: "drop", commit: item.oid };
      return {
        type: "merge",
        ...(item.oid === null ? {} : { commit: item.oid }),
        heads: item.heads,
        ...(item.message !== undefined && isAlone ? { message: item.message } : {}),
      };
    }
    case "exec":
      return { type: "exec", command: item.command.trim() };
    case "break":
      return { type: "break" };
    case "message":
      return { type: "message", message: item.message };
    case "label":
      return { type: "label", name: item.name };
    case "reset":
      return { type: "reset", target: item.target };
    case "updateRef":
      return { type: "updateRef", name: item.name };
  }
}

/* --------------------------------------------------------------- changes */

type Ids = ReadonlySet<string> | readonly string[];
const has = (ids: Ids, id: string) => (Array.isArray(ids) ? ids.includes(id) : (ids as Set<string>).has(id));

/** Chooses what happens to commits. A merge can only be kept, reworded or left out. */
export function setAction(
  items: readonly PlanItem[],
  ids: Ids,
  action: CommitAction,
  commits: Commits,
): PlanItem[] {
  let next = [...items];
  for (const { id } of items) {
    if (!has(ids, id)) continue;
    const index = next.findIndex((item) => item.id === id);
    const item = next[index] as PlanItem;
    if (item.kind === "merge") {
      if (action === "drop" || action === "pick" || action === "reword") {
        const { message: _, ...rest } = item;
        const message =
          action === "reword" ? (item.message ?? defaultMessage(next, index, commits)) : undefined;
        next[index] = { ...rest, dropped: action === "drop", ...(message === undefined ? {} : { message }) };
      }
      continue;
    }
    if (item.kind !== "commit") continue;
    const { id: own, kind, oid } = item;
    if (action === "squash" || action === "fixup") {
      if (item.action === action) continue;
      const head = headIndex(next, index - 1);
      const receiver = next[head];
      next[index] = { id: own, kind, oid, action, ...(action === "fixup" ? { useMessage: false } : {}) };
      // A message already written for the group is completed rather than replaced.
      if (receiver && isHead(receiver) && receiver.message !== undefined && action === "squash") {
        const added = commits.get(oid)?.message ?? "";
        next[head] = { ...receiver, message: joinMessages(receiver.message, added) };
      }
      next = normalize(next);
      continue;
    }
    if (action === "reword") {
      const message = item.message ?? commits.get(oid)?.message ?? "";
      next[index] = { id: own, kind, oid, action: "pick", message };
    } else {
      const keeps = action === "edit" && item.message !== undefined && meldsAfter(next, index).length > 0;
      next[index] = { id: own, kind, oid, action, ...(keeps ? { message: item.message } : {}) };
    }
  }
  return next;
}

/** For a fixup: whose message remains. Forgets the one written by hand, which would win over both. */
export const setUseMessage = (items: readonly PlanItem[], id: string, useMessage: boolean): PlanItem[] =>
  setMessage(items, id, undefined).map((item) =>
    item.id === id && item.kind === "commit" && item.action === "fixup" ? { ...item, useMessage } : item,
  );

/** Writes the message of the commit that `id` ends up in. Undefined goes back to the one git would make. */
export function setMessage(items: readonly PlanItem[], id: string, message: string | undefined): PlanItem[] {
  const index = items.findIndex((item) => item.id === id);
  const target = items[index];
  if (!target) return [...items];
  const at = target.kind === "message" ? index : headIndex(items, index);
  return items.map((item, i) => {
    if (i !== at) return item;
    if (item.kind === "message") return { ...item, message: message ?? "" };
    const { message: _, ...rest } = item as CommitItem;
    return message === undefined ? rest : { ...rest, message };
  });
}

/** With a commit go the ones melded into it. */
function withMelds(items: readonly PlanItem[], ids: Ids): Set<string> {
  const all = new Set<string>();
  items.forEach((item, i) => {
    if (!has(ids, item.id) || !isMovable(item)) return;
    all.add(item.id);
    if (isHead(item)) for (const meld of meldsAfter(items, i)) all.add(meld.id);
  });
  return all;
}

/**
 * Moves items together, in their order, so that they come right before `beforeId`, or last with null.
 * A commit takes with it those melded into it, and never lands in the middle of another group.
 */
export function moveTo(items: readonly PlanItem[], ids: Ids, beforeId: string | null): PlanItem[] {
  const chosen = withMelds(items, ids);
  const moved = items.filter((item) => chosen.has(item.id));
  if (moved.length === 0) return [...items];
  const from = beforeId === null ? items.length : items.findIndex((item) => item.id === beforeId);
  // Dropped on one of themselves: they gather there.
  const anchor = items.slice(from === -1 ? items.length : from).find((item) => !chosen.has(item.id));
  const rest = items.filter((item) => !chosen.has(item.id));
  let at = anchor ? rest.indexOf(anchor) : rest.length;
  if (!moved.every(isMeld)) while (isMeld(rest[at]) && at > 0) at++;
  rest.splice(at, 0, ...moved);
  return normalize(rest);
}

/** Moves each run of chosen items past its neighbour, later (1) or earlier (-1). At the end, they stay. */
export function moveBy(items: readonly PlanItem[], ids: Ids, step: 1 | -1): PlanItem[] {
  const chosen = withMelds(items, ids);
  const runs: string[][] = [];
  let isOpen = false;
  for (const item of items) {
    if (!isMovable(item)) continue;
    if (!chosen.has(item.id)) isOpen = false;
    else if (isOpen) runs.at(-1)?.push(item.id);
    else {
      runs.push([item.id]);
      isOpen = true;
    }
  }
  if (step === 1) runs.reverse();
  let next = [...items];
  for (const run of runs) {
    const movable = next.filter(isMovable);
    const edge = movable.findIndex((item) => item.id === (step === 1 ? run.at(-1) : run[0]));
    const neighbour = movable[edge + step];
    if (!neighbour || chosen.has(neighbour.id)) continue;
    const at = next.indexOf(neighbour);
    const isWhole = !run.every((id) => isMeld(next.find((item) => item.id === id)));
    if (step === 1) {
      const last = isWhole && isHead(neighbour) ? (meldsAfter(next, at).at(-1) ?? neighbour) : neighbour;
      next = moveTo(next, run, next[next.indexOf(last) + 1]?.id ?? null);
    } else {
      const head = isWhole && isMeld(neighbour) ? headIndex(next, at) : at;
      next = moveTo(next, run, (next[head === -1 ? at : head] as PlanItem).id);
    }
  }
  return next;
}

/** Melds commits into the oldest of them, wherever they are. */
export function meldTogether(
  items: readonly PlanItem[],
  ids: Ids,
  action: "squash" | "fixup",
  commits: Commits,
): PlanItem[] {
  const chosen = items.filter(
    (item) => has(ids, item.id) && (item.kind === "commit" || item.kind === "merge"),
  );
  const [first, ...others] = chosen;
  if (!first || others.length === 0 || others.some((item) => item.kind === "merge")) return [...items];
  const base = isHead(first) || isMeld(first) ? [...items] : setAction(items, [first.id], "pick", commits);
  const after = base[base.findIndex((item) => item.id === first.id) + 1]?.id ?? null;
  const gathered = moveTo(
    base,
    others.map((item) => item.id),
    after,
  );
  return setAction(
    gathered,
    others.map((item) => item.id),
    action,
    commits,
  );
}

export function insert(
  items: readonly PlanItem[],
  added: { kind: "break" } | { kind: "exec"; command: string },
  /** Undefined puts it last. */
  afterId: string | undefined,
): { items: PlanItem[]; id: string } {
  const item: PlanItem = { ...added, id: newId() };
  const next = [...items];
  let at = afterId === undefined ? -1 : next.findIndex((other) => other.id === afterId);
  // Not in the middle of a group: it would run on a commit that is not finished.
  while (at !== -1 && isMeld(next[at + 1])) at++;
  next.splice(at === -1 ? next.length : at + 1, 0, item);
  return { items: next, id: item.id };
}

export const setCommand = (items: readonly PlanItem[], id: string, command: string): PlanItem[] =>
  items.map((item) => (item.id === id && item.kind === "exec" ? { ...item, command } : item));

/** Takes out what is not a commit. Commits are dropped instead, so that they stay visible. */
export const remove = (items: readonly PlanItem[], ids: Ids): PlanItem[] =>
  items.filter(
    (item) => !has(ids, item.id) || !["exec", "break", "updateRef", "message"].includes(item.kind),
  );
