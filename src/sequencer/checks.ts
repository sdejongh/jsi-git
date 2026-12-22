/** What should be known about a plan before it starts. Pure: the caller gives what it read. */
import {
  type CommitItem,
  type Commits,
  headIndex,
  isAutomatic,
  isHead,
  isMeld,
  meldsAfter,
  oidOf,
  type PlanItem,
} from "./plan";
import type { Result } from "./simulate";

export type ProblemKind =
  // Git would refuse, or do something nobody wants.
  | "meldFirst"
  | "unknownLabel"
  | "emptyMessage"
  | "badCommand"
  | "nothing"
  // Allowed, but worth knowing.
  | "published"
  | "lost"
  | "allDropped"
  | "branchLeftBehind"
  | "mayConflict"
  | "emptyCommit"
  | "pendingFixups"
  | "localChanges";

export interface Problem {
  kind: ProblemKind;
  /** Errors prevent starting, warnings ask to think, notes only inform. */
  level: "error" | "warning" | "note";
  /** The steps concerned. */
  items: string[];
  /** Names or paths to show. */
  names: string[];
  count: number;
}

export interface CheckContext {
  commits: Commits;
  result: Result;
  /** Commits that a remote branch has. */
  published?: ReadonlySet<string>;
  /** Other local branches, with their commit. */
  branches?: readonly { name: string; oid: string }[];
  /** The files each commit changes, as far as they were read. */
  files?: ReadonlyMap<string, readonly string[]>;
  /** The order before any change. */
  initial?: readonly PlanItem[];
  /** Uncommitted changes in tracked files. */
  localChanges?: number;
  isStashing?: boolean;
  /** Completes a rebase in progress: the first step can be melded into the commit already made. */
  isContinuing?: boolean;
}

/** The structure of the plan: what makes it impossible to run. */
function errors(items: readonly PlanItem[], { isContinuing }: CheckContext): Problem[] {
  const problems: Problem[] = [];
  const error = (kind: ProblemKind, ids: string[], names: string[] = []) =>
    problems.push({ kind, level: "error", items: ids, names, count: ids.length });

  const orphans = items.filter((item, i) => {
    if (!isMeld(item) || headIndex(items, i) !== -1) return false;
    const isAfterReset = items.slice(0, i).some((other) => other.kind === "reset");
    return isAfterReset || !isContinuing;
  });
  if (orphans.length > 0)
    error(
      "meldFirst",
      orphans.map(({ id }) => id),
    );

  // "onto" exists in every rebase, and the labels made before this point in one that is in progress.
  const known = new Set(["onto", "[new root]"]);
  const missing: { id: string; name: string }[] = [];
  for (const item of items) {
    if (item.kind === "label") known.add(item.name);
    const needed =
      item.kind === "reset" ? [item.target] : isHead(item) && item.kind === "merge" ? item.heads : [];
    for (const name of needed) if (!known.has(name)) missing.push({ id: item.id, name });
  }
  if (missing.length > 0 && !isContinuing) {
    error(
      "unknownLabel",
      [...new Set(missing.map(({ id }) => id))],
      [...new Set(missing.map(({ name }) => name))],
    );
  }

  const blank = items.filter(
    (item) => (isHead(item) || item.kind === "message") && item.message?.trim() === "",
  );
  if (blank.length > 0)
    error(
      "emptyMessage",
      blank.map(({ id }) => id),
    );

  const commands = items.filter(
    (item) => item.kind === "exec" && (item.command.trim() === "" || /[\n\r\0]/.test(item.command.trim())),
  );
  if (commands.length > 0)
    error(
      "badCommand",
      commands.map(({ id }) => id),
    );
  if (items.length === 0 && !isContinuing) error("nothing", []);
  return problems;
}

/** Pairs of commits that change the same files and whose order is not the same any more. */
function reordered(items: readonly PlanItem[], { files, initial }: CheckContext) {
  if (!files || !initial) return { ids: [], paths: [] };
  const rank = new Map(
    initial.flatMap((item, i) => (item.kind === "commit" ? [[item.oid, i] as const] : [])),
  );
  const ids = new Set<string>();
  const paths = new Set<string>();
  const applied = items.filter((item): item is CommitItem => item.kind === "commit");
  const left = applied.filter(({ action }) => action === "drop");
  const compare = (first: CommitItem, second: CommitItem, blamed: CommitItem) => {
    const own = files.get(first.oid) ?? [];
    const common = (files.get(second.oid) ?? []).filter((path) => own.includes(path));
    if (common.length === 0) return;
    ids.add(blamed.id);
    for (const path of common) paths.add(path);
  };
  const kept = applied.filter(({ action }) => action !== "drop");
  kept.forEach((later, i) => {
    for (const earlier of kept.slice(0, i)) {
      if ((rank.get(earlier.oid) ?? 0) > (rank.get(later.oid) ?? 0)) compare(earlier, later, earlier);
    }
    // It was written on top of changes that will not be there.
    for (const gone of left)
      if ((rank.get(gone.oid) ?? 0) < (rank.get(later.oid) ?? 0)) compare(gone, later, later);
  });
  return { ids: [...ids], paths: [...paths] };
}

export function checkPlan(items: readonly PlanItem[], context: CheckContext): Problem[] {
  const { commits, result, published, branches = [], files, localChanges = 0, isStashing } = context;
  const problems = errors(items, context);
  const add = (level: Problem["level"], kind: ProblemKind, ids: string[], names: string[], count: number) =>
    problems.push({ kind, level, items: ids, names, count });
  const idOf = new Map(
    items.flatMap((item) => (oidOf(item) === null ? [] : [[oidOf(item) as string, item.id]])),
  );
  const idsOf = (oids: readonly string[]) => oids.flatMap((oid) => idOf.get(oid) ?? []);

  /** Those that will not exist any more under the same id. */
  const kept = new Set(result.commits.flatMap((commit) => (commit.isUnchanged ? commit.sources : [])));
  const replaced = [...idOf.keys()].filter((oid) => !kept.has(oid));

  if (published) {
    const seen = replaced.filter((oid) => published.has(oid));
    if (seen.length > 0) add("warning", "published", idsOf(seen), [], seen.length);
  }
  const picked = items.some((item) => isHead(item));
  if (!picked && result.dropped.length > 0 && !context.isContinuing) {
    add("warning", "allDropped", [], [], result.dropped.length);
  }
  if (result.lost.length > 0) add("warning", "lost", idsOf(result.lost), [], result.lost.length);

  const moved = new Set(items.flatMap((item) => (item.kind === "updateRef" ? [item.name] : [])));
  const behind = branches.filter(
    ({ name, oid }) => replaced.includes(oid) && !moved.has(`refs/heads/${name}`),
  );
  if (behind.length > 0)
    add(
      "warning",
      "branchLeftBehind",
      idsOf(behind.map(({ oid }) => oid)),
      behind.map(({ name }) => name),
      behind.length,
    );

  const { ids, paths } = reordered(items, context);
  if (ids.length > 0) add("note", "mayConflict", ids, paths, ids.length);

  if (files) {
    const empty = items.filter(
      (item) => item.kind === "commit" && item.action !== "drop" && files.get(item.oid)?.length === 0,
    );
    if (empty.length > 0)
      add(
        "note",
        "emptyCommit",
        empty.map(({ id }) => id),
        [],
        empty.length,
      );
  }
  const pending = items.filter(
    (item) =>
      item.kind === "commit" &&
      item.action === "pick" &&
      item.message === undefined &&
      isAutomatic(commits.get(item.oid)?.message ?? ""),
  );
  if (pending.length > 0)
    add(
      "note",
      "pendingFixups",
      pending.map(({ id }) => id),
      [],
      pending.length,
    );
  if (localChanges > 0) {
    if (isStashing) add("note", "localChanges", [], [], localChanges);
    else add("error", "localChanges", [], [], localChanges);
  }
  return problems;
}

export const canStart = (problems: readonly Problem[]) => problems.every(({ level }) => level !== "error");

/** How many commits a group will be made of, for its row. */
export const groupSize = (items: readonly PlanItem[], index: number) => 1 + meldsAfter(items, index).length;
