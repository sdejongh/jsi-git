/**
 * A small git for the browser preview and the tests: what rewrites the history changes the data of the
 * mock repository, and Undo brings it back. Only imported by the mock.ts of the features.
 */
import type { BranchTip } from "@/bindings/BranchTip";
import type { Commit } from "@/bindings/Commit";
import type { DiffHunk } from "@/bindings/DiffHunk";
import type { FileChange } from "@/bindings/FileChange";
import type { OperationResult } from "@/bindings/OperationResult";
import type { RebaseCommit } from "@/bindings/RebaseCommit";
import type { RebaseState } from "@/bindings/RebaseState";
import type { RebaseStep } from "@/bindings/RebaseStep";
import type { StopReason } from "@/bindings/StopReason";
import { mockError, mockRepo, updateSummary } from "@/ipc/mock";
import type { MockRepo, Restore } from "@/ipc/mock/data";
import {
  bodyOf,
  createOid,
  createRandom,
  filesOf,
  hunksOf,
  looseCommits,
  recordCommit,
  refLabel,
} from "@/ipc/mock/history";
import { restorePoint, takeStaged } from "@/ipc/mock/worktree";
import type { FileStatus, OperationKind, RepoId, RepoSummary, UndoEntry } from "@/ipc/types";
import { type MeldItem, meldMessage } from "./plan";

/* ------------------------------------------------------------------ state */

const ready = new WeakSet<MockRepo>();
const sessions = new WeakMap<MockRepo, Session>();
/** What each restore point saw, by its id. */
const seen = new Map<string, Pick<MockRepo, "branches" | "files">>();
/** Every commit ever seen, for those that no branch leads to any more. */
const known = new WeakMap<MockRepo, Map<string, Commit>>();
const lastList = new WeakMap<MockRepo, Commit[]>();

/** The repository, ready to be changed. */
export function openRepo(repoId: RepoId): MockRepo {
  const repo = mockRepo(repoId);
  if (!ready.has(repo)) {
    ready.add(repo);
    const { commits, branches } = repo;
    // Computed on demand until now.
    Object.defineProperties(repo, {
      commits: { value: commits, writable: true, enumerable: true, configurable: true },
      branches: { value: branches, writable: true, enumerable: true, configurable: true },
    });
    known.set(repo, new Map());
    // The summary of the examples has an id of its own, to not make their history at startup.
    if (repo.summary.branch.name !== null) {
      const tip = repo.branches.local.find((branch) => branch.isHead)?.tip.oid;
      if (tip) updateSummary(repoId, { branch: { oid: tip } }, "status");
    }
  }
  // Other features make commits too.
  if (lastList.get(repo) !== repo.commits) {
    lastList.set(repo, repo.commits);
    for (const commit of repo.commits) known.get(repo)?.set(commit.oid, commit);
    // Not all of them: they are what a rewrite can leave behind.
    for (const commit of repo.commits.slice(0, 500)) looseCommits.set(commit.oid, commit);
  }
  return repo;
}

/** Brings back a session in progress along with the rest. */
const withSession = (repoId: RepoId, restore: Restore, session: Session | undefined): Restore => {
  const saved = structuredClone(session);
  return () => {
    const repo = openRepo(repoId);
    const current = sessions.get(repo);
    const back = withSession(repoId, restore(), current);
    if (saved) sessions.set(repo, structuredClone(saved));
    else sessions.delete(repo);
    recordMoves(repoId);
    updateSummary(repoId, {}, "refs", "status", "operation", "stash");
    return back;
  };
};

const both =
  (one: Restore, other: Restore): Restore =>
  () =>
    both(one(), other());

/** Brings back a value that is kept outside the repository, such as the notes. */
export function restoring<T>(read: () => T, write: (value: T) => void): Restore {
  const saved = structuredClone(read());
  return () => {
    const back = restoring(read, write);
    write(structuredClone(saved));
    return back;
  };
}

/** Call it before changing anything. `also` brings back what the repository does not hold. */
export function takeRestorePoint(
  repoId: RepoId,
  operation: string,
  detail: string | null = null,
  also?: Restore,
): void {
  const repo = openRepo(repoId);
  // The past is made up from the state before.
  movesOf(repoId);
  restorePoint(repoId, operation, detail);
  const { id } = repo.undo[0] as UndoEntry;
  const restore = withSession(repoId, repo.restores.get(id) as Restore, sessions.get(repo));
  repo.restores.set(id, also ? both(restore, also) : restore);
  seen.set(id, structuredClone({ branches: repo.branches, files: repo.files }));
  repo.redo.length = 0;
}

/** What going back to a restore point would change. */
export function compareState(repoId: RepoId, target: UndoEntry): { refs: string[]; files: string[] } {
  const repo = openRepo(repoId);
  const before = seen.get(target.id);
  if (!before) return { refs: [], files: [] };
  const tips = new Map(repo.branches.local.map(({ fullName, tip }) => [fullName, tip.oid]));
  const old = new Map(before.branches.local.map(({ fullName, tip }) => [fullName, tip.oid]));
  const names = [...new Set([...old.keys(), ...tips.keys()])];
  const paths = (files: FileStatus[]) => new Set(files.map((file) => JSON.stringify(file)));
  const [then, now] = [paths(before.files), paths(repo.files)];
  const changed = [...then, ...now].filter((file) => !then.has(file) || !now.has(file));
  return {
    refs: names.filter((name) => tips.get(name) !== old.get(name)),
    files: [...new Set(changed.map((file) => (JSON.parse(file) as FileStatus).path))],
  };
}

/* ---------------------------------------------------------------- commits */

export const headOid = (repo: MockRepo): string => {
  if (repo.summary.branch.name === null && repo.summary.branch.oid) {
    const oid = repo.summary.branch.oid;
    if (known.get(repo)?.has(oid)) return oid;
  }
  return repo.branches.local.find((branch) => branch.isHead)?.tip.oid ?? (repo.commits[0] as Commit).oid;
};

const find = (repo: MockRepo, oid: string) => known.get(repo)?.get(oid);

/** Ids, names, `HEAD`, `~n` and `^`. */
export function resolve(repo: MockRepo, revision: string): Commit {
  const [, base = "", steps, caret] = /^(.*?)(?:~(\d+)|(\^))?$/.exec(revision) ?? [];
  const { local, remote } = repo.branches;
  const oid =
    base === "HEAD"
      ? headOid(repo)
      : (local.find((item) => item.name === base || item.fullName === base)?.tip.oid ??
        repo.commits.find((item) => item.refs.some((ref) => ref.name === base || ref.fullName === base))
          ?.oid ??
        remote.find((item) => `${item.remote}/${item.name}` === base || item.fullName === base)?.tip.oid ??
        base);
  let commit =
    find(repo, oid) ??
    (oid.length >= 4
      ? [...(known.get(repo)?.values() ?? [])].find((it) => it.oid.startsWith(oid))
      : undefined);
  for (let i = Number(steps ?? (caret ? 1 : 0)); commit && i > 0; i--)
    commit = find(repo, commit.parents[0] ?? "");
  if (!commit)
    throw mockError("revisionNotFound", `fatal: ambiguous argument '${revision}': unknown revision`);
  return commit;
}

export function ancestors(repo: MockRepo, tips: readonly string[]): Set<string> {
  const seen = new Set<string>();
  const queue = [...tips];
  for (let oid = queue.pop(); oid !== undefined; oid = queue.pop()) {
    if (seen.has(oid)) continue;
    seen.add(oid);
    queue.push(...(find(repo, oid)?.parents ?? []));
  }
  return seen;
}

export const messageOf = (commit: Commit): string => {
  const body = bodyOf(commit);
  return body ? `${commit.subject}\n\n${body}` : commit.subject;
};
const withMessage = (commit: Commit): RebaseCommit => ({ commit, message: messageOf(commit) });

let made = 0;
const me = { name: "Robin Mercier", email: "robin@example.org", utcOffset: 60 };

export interface NewCommit {
  parents: string[];
  message: string;
  files: FileChange[];
  /** Keeps its author and its changes. */
  from?: Commit;
  /** Other commits whose changes it takes. */
  content?: readonly string[];
}

function hunksFrom(oids: readonly string[]): Map<string, DiffHunk[]> {
  const hunks = new Map<string, DiffHunk[]>();
  for (const oid of oids) for (const { path } of filesOf(oid)) hunks.set(path, hunksOf(oid, path));
  return hunks;
}

/** Writes a commit that no branch leads to yet. */
export function writeCommit(
  repo: MockRepo,
  { parents, message, files, from, content = [] }: NewCommit,
): Commit {
  const [subject = "", ...rest] = message.trim().split("\n");
  const now = { ...me, time: Math.floor(Date.now() / 1000) };
  const oid = createOid(createRandom(800_000 + ++made));
  const commit: Commit = { oid, parents, author: from?.author ?? now, committer: now, subject, refs: [] };
  const hunks = hunksFrom(from ? [from.oid, ...content] : content);
  recordCommit(oid, { body: rest.join("\n").trim(), files, hunks });
  known.get(repo)?.set(oid, commit);
  looseCommits.set(oid, commit);
  // Newer than its parents, so it comes first.
  repo.commits = [commit, ...repo.commits];
  return commit;
}

const tipOf = ({ oid, subject, author, committer }: Commit): BranchTip => ({
  oid,
  subject,
  authorName: author.name,
  time: committer.time,
});

/** Moves a local branch, or HEAD alone with null, and the labels of the history. */
export function moveBranch(repo: MockRepo, name: string | null, oid: string): void {
  const commit = resolve(repo, oid);
  const branch = repo.branches.local.find((item) => item.name === name);
  if (branch) branch.tip = tipOf(commit);
  const isHead = name === null || (branch?.isHead ?? false);
  if (isHead) repo.summary.branch.oid = oid;
  const label = name === null ? refLabel("head", "HEAD", true) : refLabel("localBranch", name, isHead);
  repo.commits = repo.commits.map((item) => {
    const refs = item.refs.filter((ref) => ref.kind !== label.kind || ref.name !== label.name);
    const own = item.oid === commit.oid ? [label, ...refs] : refs;
    if (own.length === item.refs.length && item.oid !== commit.oid) return item;
    const next = { ...item, refs: own };
    known.get(repo)?.set(item.oid, next);
    return next;
  });
  bringBack(repo, commit.oid, label);
}

/** The history lists what refs lead to: a commit found again has to be in it. */
function bringBack(repo: MockRepo, oid: string, label: ReturnType<typeof refLabel>): void {
  const listed = new Set(repo.commits.map((commit) => commit.oid));
  const missing: Commit[] = [];
  for (const id of ancestors(repo, [oid])) {
    if (listed.has(id)) continue;
    const commit = find(repo, id) as Commit;
    missing.push(id === oid ? { ...commit, refs: [label] } : { ...commit, refs: [] });
  }
  if (missing.length > 0) repo.commits = [...missing, ...repo.commits];
}

export function createBranch(repoId: RepoId, name: string, oid: string): void {
  const repo = openRepo(repoId);
  if (repo.branches.local.some((branch) => branch.name === name)) {
    throw mockError("alreadyExists", `fatal: a branch named '${name}' already exists`);
  }
  const tip = tipOf(resolve(repo, oid));
  repo.branches.local.push({
    name,
    fullName: `refs/heads/${name}`,
    isHead: false,
    upstream: null,
    worktree: null,
    tip,
  });
  moveBranch(repo, name, tip.oid);
}

/** Takes out the commits that no ref leads to, counts what there is to push and pull, and says so. */
export function settle(repoId: RepoId, summary: Partial<Omit<RepoSummary, "branch">> = {}): void {
  const repo = openRepo(repoId);
  const tips = repo.commits.filter((commit) => commit.refs.length > 0).map(({ oid }) => oid);
  const reachable = ancestors(repo, [...tips, headOid(repo)]);
  repo.commits = repo.commits.filter((commit) => reachable.has(commit.oid));
  const head = repo.branches.local.find((branch) => branch.isHead);
  const upstream = repo.summary.branch.upstream;
  let counts = {};
  if (head && upstream) {
    const remote = repo.commits.find((commit) => commit.refs.some((ref) => ref.name === upstream));
    if (remote) {
      const own = ancestors(repo, [head.tip.oid]);
      const theirs = ancestors(repo, [remote.oid]);
      counts = {
        ahead: [...own].filter((oid) => !theirs.has(oid)).length,
        behind: [...theirs].filter((oid) => !own.has(oid)).length,
      };
    }
  }
  const { files } = repo;
  recordMoves(repoId);
  updateSummary(
    repoId,
    {
      changes: files.length,
      conflicts: files.filter((file) => file.conflict !== null).length,
      ...summary,
      branch: counts,
    },
    "refs",
    "status",
    "operation",
    "stash",
  );
}

/* ------------------------------------------------------------------- plan */

const isIn = (set: ReadonlySet<string>, oid: string | undefined): oid is string =>
  oid !== undefined && set.has(oid);

const labelOf = (commit: Commit) =>
  (/^Merge (?:\S+ )*?'([^']+)'/.exec(commit.subject)?.[1] ?? commit.oid.slice(0, 7)).replace(
    /[^\w.-]+/g,
    "-",
  );

export interface PlanRequest {
  upstream?: string;
  onto?: string;
  keepBase?: boolean;
  merges: boolean;
  updateRefs: boolean;
}

/** The commits of a rebase, parents first, with the labels that merges need. */
export function makePlan(repo: MockRepo, tip: string, request: PlanRequest) {
  const { upstream, onto, keepBase, merges, updateRefs } = request;
  const base = upstream === undefined ? null : resolve(repo, upstream).oid;
  const excluded = base === null ? new Set<string>() : ancestors(repo, [base]);
  const own = new Set([...ancestors(repo, [tip])].filter((oid) => !excluded.has(oid)));
  const mergeBase = repo.commits.find(({ oid }) => excluded.has(oid) && ancestors(repo, [tip]).has(oid))?.oid;
  const target = onto ? resolve(repo, onto).oid : keepBase ? (mergeBase ?? base) : base;

  const order: Commit[] = [];
  const seen = new Set<string>();
  const visit = (first: string) => {
    // With a stack: a branch can be long.
    const stack: { oid: string; isDone: boolean }[] = [{ oid: first, isDone: false }];
    for (let top = stack.pop(); top; top = stack.pop()) {
      const commit = find(repo, top.oid);
      if (!commit || !own.has(top.oid)) continue;
      if (top.isDone) {
        order.push(commit);
        continue;
      }
      if (seen.has(top.oid)) continue;
      seen.add(top.oid);
      stack.push({ oid: top.oid, isDone: true });
      // The first parent is read last, to come right before.
      for (const oid of commit.parents) stack.push({ oid, isDone: false });
    }
  };
  visit(tip);

  const steps: RebaseStep[] = [];
  const names = new Map<string, string>();
  const nameIt = (oid: string, name: string) => {
    if (names.has(oid)) return;
    const taken = new Set(names.values());
    let label = name;
    for (let i = 2; taken.has(label); i++) label = `${name}-${i}`;
    names.set(oid, label);
  };
  if (merges) {
    for (const commit of order) {
      commit.parents.slice(1).forEach((oid) => {
        if (own.has(oid)) nameIt(oid, labelOf(commit));
      });
    }
    order.forEach((commit, i) => {
      const [parent] = commit.parents;
      if (isIn(own, parent) && order[i - 1]?.oid !== parent) nameIt(parent, parent.slice(0, 7));
    });
    if (order.some((commit) => commit.parents.length > 1)) steps.push({ type: "label", name: "onto" });
  }
  const hasMerges = steps.length > 0;
  order.forEach((commit, i) => {
    const [parent] = commit.parents;
    const isMerge = commit.parents.length > 1;
    if (isMerge && !merges) return;
    if (hasMerges && (i === 0 || order[i - 1]?.oid !== parent)) {
      steps.push({ type: "reset", target: isIn(own, parent) ? (names.get(parent) as string) : "onto" });
    }
    if (isMerge) {
      const heads = commit.parents.slice(1).map((oid) => names.get(oid) ?? oid);
      steps.push({ type: "merge", commit: commit.oid, heads });
    } else steps.push({ type: "pick", commit: commit.oid });
    for (const branch of repo.branches.local) {
      const isElsewhere = branch.isHead || branch.worktree !== null;
      if (updateRefs && branch.tip.oid === commit.oid && !isElsewhere)
        steps.push({ type: "updateRef", name: branch.fullName });
    }
    const name = names.get(commit.oid);
    if (hasMerges && name) steps.push({ type: "label", name });
  });
  return { steps, onto: target, commits: order.map(withMessage) };
}

/* -------------------------------------------------------------- execution */

export interface Session {
  kind: OperationKind;
  /** The branch to move at the end. Null when HEAD is detached. */
  branch: string | null;
  onto: string | null;
  originalHead: string;
  done: RebaseStep[];
  todo: RebaseStep[];
  commits: RebaseCommit[];
  labels: Record<string, string>;
  /** Branches to move at the end. */
  refs: Record<string, string>;
  isForced: boolean;
  /** Local changes to put back at the end. */
  setAside: FileStatus[];
  reason: StopReason | null;
  /** The commit whose conflicts are being resolved. */
  applying: { oid: string; parents: string[]; message: string; files: FileChange[] } | null;
}

export const sessionOf = (repoId: RepoId) => sessions.get(openRepo(repoId));

const conflicted = (path: string): FileStatus => ({
  path,
  originalPath: null,
  kind: "conflicted",
  staged: null,
  unstaged: null,
  conflict: "bothModified",
  submodule: null,
});

const joinFiles = (first: FileChange[], second: FileChange[]) => [
  ...new Map([...first, ...second].map((file) => [file.path, file])).values(),
];

/** The one file that never merges, so that a conflict can be made on purpose. */
const quarrelsome = "src/middleware/rate_limit.rs";
const touches = (oid: string) => filesOf(oid).some((file) => file.path === quarrelsome);

export interface SessionStart {
  kind: OperationKind;
  steps: RebaseStep[];
  commits: RebaseCommit[];
  /** Where to begin. */
  onto: string;
  branch: string | null;
  isForced?: boolean;
  setAside?: FileStatus[];
}

export function startSession(repoId: RepoId, start: SessionStart): OperationResult {
  const repo = openRepo(repoId);
  const { kind, steps, commits, onto, branch, isForced = false, setAside = [] } = start;
  sessions.set(repo, {
    kind,
    branch,
    onto,
    originalHead: headOid(repo),
    done: [],
    todo: steps,
    commits,
    labels: { onto, "[new root]": onto },
    refs: {},
    isForced,
    setAside,
    reason: null,
    applying: null,
  });
  if (setAside.length > 0) repo.files = repo.files.filter((file) => !setAside.includes(file));
  repo.summary.branch.oid = onto;
  return advance(repoId);
}

function stop(repoId: RepoId, session: Session, reason: StopReason, commit: string | null): OperationResult {
  const repo = openRepo(repoId);
  session.reason = reason;
  const conflicts = repo.files.flatMap((file) => (file.conflict === null ? [] : [file.path]));
  // Git detaches HEAD while it rebases.
  if (session.kind === "rebase") moveDetached(repo);
  settle(repoId, {
    operations: [
      {
        kind: session.kind,
        commits: commit ? [commit] : [],
        branch: session.kind === "rebase" ? session.branch : null,
        onto: session.kind === "rebase" ? session.onto : null,
        step: session.done.length,
        total: session.done.length + session.todo.length,
      },
    ],
  });
  return { outcome: { type: "stopped", reason, commit, conflicts }, output: "", autostashConflict: false };
}

function moveDetached(repo: MockRepo): void {
  const oid = repo.summary.branch.oid as string;
  for (const branch of repo.branches.local) branch.isHead = false;
  repo.summary.branch.name = null;
  repo.commits = repo.commits.map((commit) =>
    commit.refs.some((ref) => ref.isHead)
      ? { ...commit, refs: commit.refs.map((ref) => ({ ...ref, isHead: false })) }
      : commit,
  );
  moveBranch(repo, null, oid);
}

/** Runs the steps up to the next stop, or to the end. */
export function advance(repoId: RepoId): OperationResult {
  const repo = openRepo(repoId);
  const session = sessions.get(repo) as Session;
  const { branch: head } = repo.summary;
  const at = () => head.oid as string;
  session.reason = null;
  const original = (id: string) =>
    session.commits.find(({ commit }) => commit.oid.startsWith(id)) as RebaseCommit;
  /** Commits passed over so far: applying one before another that came first in the history can conflict. */
  const rank = new Map(session.commits.map(({ commit }, i) => [commit.oid, i]));

  for (let step = session.todo.shift(); step; step = session.todo.shift()) {
    session.done.push(step);
    switch (step.type) {
      case "pick":
      case "reword":
      case "edit": {
        const { commit, message } = original(step.commit);
        const text = step.type === "reword" ? (step.message ?? message) : message;
        const isSame = !session.isForced && commit.parents[0] === at() && text === message;
        if (isSame) head.oid = commit.oid;
        else {
          const waiting = session.todo.some(
            (later) =>
              "commit" in later &&
              later.commit !== undefined &&
              later.type !== "drop" &&
              (rank.get(later.commit) ?? 0) < (rank.get(commit.oid) ?? 0) &&
              touches(later.commit),
          );
          const next = { oid: commit.oid, parents: [at()], message: text, files: filesOf(commit.oid) };
          if (waiting && touches(commit.oid)) {
            session.applying = next;
            repo.files = [conflicted(quarrelsome), ...repo.files];
            return stop(repoId, session, "conflicts", commit.oid);
          }
          head.oid = writeCommit(repo, { ...next, from: commit }).oid;
        }
        if (step.type === "edit") return stop(repoId, session, "edit", commit.oid);
        break;
      }
      case "squash":
      case "fixup": {
        const { commit, message } = original(step.commit);
        const before = resolve(repo, at());
        const item: MeldItem = {
          id: "",
          kind: "commit",
          oid: commit.oid,
          action: step.type,
          ...(step.type === "squash" && step.message !== undefined ? { message: step.message } : {}),
          ...(step.type === "fixup" ? { useMessage: step.useMessage } : {}),
        };
        head.oid = writeCommit(repo, {
          parents: before.parents,
          message: meldMessage(messageOf(before), item, message),
          files: joinFiles(filesOf(before.oid), filesOf(commit.oid)),
          from: before,
          content: [commit.oid],
        }).oid;
        break;
      }
      case "message": {
        const before = resolve(repo, at());
        head.oid = writeCommit(repo, {
          parents: before.parents,
          message: step.message,
          files: filesOf(before.oid),
          from: before,
        }).oid;
        break;
      }
      case "merge": {
        const model = step.commit === undefined ? undefined : original(step.commit);
        const parents = [at(), ...step.heads.map((name) => session.labels[name] ?? name)];
        const included = ancestors(repo, [at()]);
        if (parents.every((oid) => included.has(oid))) break;
        const isSame =
          !session.isForced && step.message === undefined && model?.commit.parents.join() === parents.join();
        head.oid = isSame
          ? (model as RebaseCommit).commit.oid
          : writeCommit(repo, {
              parents,
              message: step.message ?? model?.message ?? `Merge branch '${step.heads.join("' and '")}'`,
              files: model ? filesOf(model.commit.oid) : [],
              from: model?.commit,
            }).oid;
        break;
      }
      case "label":
        session.labels[step.name] = at();
        break;
      case "reset":
        head.oid = session.labels[step.target] ?? at();
        break;
      case "updateRef":
        session.refs[step.name.replace("refs/heads/", "")] = at();
        break;
      case "exec":
        if (step.command.startsWith("false")) return stop(repoId, session, "execFailed", null);
        break;
      case "break":
        return stop(repoId, session, "break", null);
      case "drop":
        break;
    }
  }
  return complete(repoId, session);
}

function complete(repoId: RepoId, session: Session): OperationResult {
  const repo = openRepo(repoId);
  const oid = repo.summary.branch.oid as string;
  leave(repo, session);
  for (const [name, tip] of Object.entries(session.refs)) moveBranch(repo, name, tip);
  moveBranch(repo, session.branch, oid);
  settle(repoId, { operations: [] });
  const type = oid === session.originalHead ? "upToDate" : "completed";
  return {
    outcome: type === "completed" ? { type, head: oid } : { type },
    output: "",
    autostashConflict: false,
  };
}

function leave(repo: MockRepo, session: Session): void {
  sessions.delete(repo);
  repo.files = [
    ...repo.files.filter((file) => file.conflict === null && file.kind === "untracked"),
    ...session.setAside,
  ];
  for (const branch of repo.branches.local) branch.isHead = branch.name === session.branch;
  if (session.branch === null) return;
  repo.summary.branch.name = session.branch;
  repo.commits = repo.commits.map((commit) =>
    commit.refs.some((ref) => ref.kind === "head")
      ? { ...commit, refs: commit.refs.filter((ref) => ref.kind !== "head") }
      : commit,
  );
}

/** Commits what was waiting, then goes on. */
export function continueSession(repoId: RepoId, message?: string): OperationResult {
  const repo = openRepo(repoId);
  const session = sessions.get(repo) as Session;
  if (repo.files.some((file) => file.conflict !== null)) {
    throw mockError("unmergedFiles", "error: Committing is not possible because you have unmerged files.");
  }
  const { applying } = session;
  if (applying) {
    session.applying = null;
    const from = resolve(repo, applying.oid);
    const { oid } = writeCommit(repo, { ...applying, message: message ?? applying.message, from });
    repo.summary.branch.oid = oid;
    repo.files = repo.files.filter((file) => file.staged === null);
    if (session.kind !== "rebase") moveBranch(repo, session.branch, oid);
  } else if (session.reason === "edit" && repo.files.some((file) => file.staged !== null)) {
    const last = resolve(repo, repo.summary.branch.oid as string);
    const { files } = takeStaged(repoId);
    const all = joinFiles(filesOf(last.oid), files);
    const next = { parents: last.parents, message: message ?? messageOf(last), files: all, from: last };
    repo.summary.branch.oid = writeCommit(repo, next).oid;
  }
  return advance(repoId);
}

export function skipStep(repoId: RepoId): OperationResult {
  const repo = openRepo(repoId);
  const session = sessions.get(repo) as Session;
  session.applying = null;
  repo.files = repo.files.filter((file) => file.kind === "untracked");
  return advance(repoId);
}

export function endSession(repoId: RepoId, isAborted: boolean): void {
  const repo = openRepo(repoId);
  const session = sessions.get(repo) as Session;
  const oid = isAborted ? session.originalHead : (repo.summary.branch.oid as string);
  leave(repo, session);
  moveBranch(repo, session.branch, oid);
  settle(repoId, { operations: [] });
}

export function stateOfSession(repoId: RepoId): RebaseState | null {
  const repo = openRepo(repoId);
  const session = sessions.get(repo);
  if (session?.kind !== "rebase") return null;
  const { branch, onto, originalHead, reason, applying, done, todo, commits } = session;
  const last = done.at(-1);
  return {
    branch,
    onto,
    originalHead,
    reason: reason ?? "break",
    conflicts: repo.files.flatMap((file) => (file.conflict === null ? [] : [file.path])),
    commit: applying?.oid ?? (reason === "edit" && last && "commit" in last ? (last.commit ?? null) : null),
    message: applying?.message ?? null,
    done,
    todo,
    commits,
    canEditTodo: true,
  };
}

/* ----------------------------------------------------------------- reflog */

export interface Move {
  oid: string;
  time: number;
  action: string;
  message: string;
}
/** By ref, newest first. HEAD is "". */
const moves = new WeakMap<MockRepo, Map<string, Move[]>>();

const positions = (repo: MockRepo): [string, string][] => [
  ["", headOid(repo)],
  ...repo.branches.local.map(({ fullName, tip }): [string, string] => [fullName, tip.oid]),
];

/** The past positions of the refs. A short past is made up the first time. */
export function movesOf(repoId: RepoId): Map<string, Move[]> {
  const repo = openRepo(repoId);
  let all = moves.get(repo);
  if (!all) {
    all = new Map();
    for (const [ref, tip] of positions(repo)) all.set(ref, inventPast(repo, tip, ref === ""));
    moves.set(repo, all);
  } else recordMoves(repoId, all);
  return all;
}

function inventPast(repo: MockRepo, tip: string, isHead: boolean): Move[] {
  const list: Move[] = [];
  let time = Math.floor(Date.now() / 1000) - 1800;
  let commit = find(repo, tip);
  const add = (oid: string, action: string, message: string) => {
    list.push({ oid, time, action, message });
    time -= 5400;
  };
  for (let i = 0; commit && i < 6; i++) {
    const isMerge = commit.parents.length > 1;
    add(
      commit.oid,
      isMerge ? `merge ${/'(.+?)'/.exec(commit.subject)?.[1] ?? "develop"}` : "commit",
      isMerge ? "Merge made by the 'ort' strategy." : commit.subject,
    );
    if (isHead && i === 1) {
      const lost = lose(repo, commit, "wip: try a token bucket", time);
      add(commit.oid, "reset", `moving to ${commit.oid.slice(0, 8)}`);
      add(lost.oid, "commit", lost.subject);
    }
    if (isHead && i === 2) {
      add(commit.oid, "rebase (finish)", `returning to refs/heads/${repo.summary.branch.name ?? "main"}`);
      add(commit.oid, "rebase (pick)", commit.subject);
      add(commit.oid, "rebase (start)", "checkout origin/main");
      add(commit.oid, "checkout", `moving from develop to ${repo.summary.branch.name ?? "main"}`);
      const amended = lose(repo, commit, `${commit.subject} (first version)`, time);
      add(commit.oid, "commit (amend)", commit.subject);
      add(amended.oid, "commit", amended.subject);
    }
    commit = find(repo, commit.parents[0] ?? "");
  }
  return list;
}

/** A commit that no branch leads to. */
function lose(repo: MockRepo, model: Commit, subject: string, time: number): Commit {
  const oid = createOid(createRandom(700_000 + ++made));
  const committer = { ...model.committer, time };
  const commit: Commit = { oid, parents: model.parents, author: committer, committer, subject, refs: [] };
  recordCommit(oid, { body: "", files: filesOf(model.oid), hunks: hunksFrom([model.oid]) });
  known.get(repo)?.set(oid, commit);
  looseCommits.set(oid, commit);
  return commit;
}

export const subjectOfCommit = (repoId: RepoId, oid: string) => find(openRepo(repoId), oid)?.subject ?? "";

/** Those no ref leads to, newest first. */
export function lostCommits(repoId: RepoId): Commit[] {
  movesOf(repoId);
  const repo = openRepo(repoId);
  const tips = [...positions(repo).map(([, oid]) => oid), ...repo.commits.map(({ oid }) => oid)];
  const reachable = ancestors(repo, tips);
  return [...(known.get(repo)?.values() ?? [])]
    .filter(({ oid }) => !reachable.has(oid))
    .sort((a, b) => b.committer.time - a.committer.time);
}

/** What git calls each operation in the reflog. */
const actions: Record<string, string> = {
  rebase: "rebase (finish)",
  rebaseContinue: "rebase (finish)",
  rebaseSkip: "rebase (finish)",
  rebaseAbort: "rebase (abort)",
  cherryPick: "cherry-pick",
  pickContinue: "cherry-pick",
  revert: "revert",
  am: "am",
  commit: "commit",
  amend: "commit (amend)",
  merge: "merge",
};
const namesCommit = new Set(["cherryPick", "revert", "commit", "amend"]);

/** Writes in the reflog what an operation moved. */
function recordMoves(repoId: RepoId, all = moves.get(openRepo(repoId))): void {
  if (!all) return;
  const repo = openRepo(repoId);
  const { operation = "reset" } = repo.undo[0] ?? {};
  for (const [ref, oid] of positions(repo)) {
    const list = all.get(ref);
    if (list?.[0]?.oid === oid) continue;
    const subject = find(repo, oid)?.subject ?? "";
    const move: Move = {
      oid,
      time: Math.floor(Date.now() / 1000),
      action: list ? (actions[operation] ?? "reset") : "branch",
      message: !list
        ? `Created from ${oid.slice(0, 8)}`
        : namesCommit.has(operation)
          ? subject
          : `moving to ${oid.slice(0, 8)}`,
    };
    all.set(ref, [move, ...(list ?? [])]);
  }
}
