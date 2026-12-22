import type { ContinueOptions } from "@/bindings/ContinueOptions";
import type { OperationResult } from "@/bindings/OperationResult";
import type { RangeDiffEntry } from "@/bindings/RangeDiffEntry";
import type { RebaseCommit } from "@/bindings/RebaseCommit";
import type { RebaseOptions } from "@/bindings/RebaseOptions";
import type { RebasePlan } from "@/bindings/RebasePlan";
import type { RebaseStep } from "@/bindings/RebaseStep";
import type { RebaseTarget } from "@/bindings/RebaseTarget";
import type { RevisionRange } from "@/bindings/RevisionRange";
import { mockHandlers as conflicts } from "@/features/conflicts/mock";
import {
  asOperation,
  changed,
  logCommand,
  type MockHandler,
  type MockHandlers,
  mockError,
  pause,
} from "@/ipc/mock";
import type { RepoId } from "@/ipc/types";
import {
  ancestors,
  continueSession,
  endSession,
  headOid,
  makePlan,
  messageOf,
  openRepo,
  resolve,
  sessionOf,
  skipStep,
  startSession,
  stateOfSession,
  takeRestorePoint,
} from "@/sequencer/mock";
import { isAutomatic } from "@/sequencer/plan";

interface Request {
  repoId: RepoId;
  target?: RebaseTarget;
  options?: RebaseOptions;
}

function planFor({ repoId, target = {}, options = {} }: Request) {
  const repo = openRepo(repoId);
  const head = target.branch ? resolve(repo, target.branch).oid : headOid(repo);
  const plan = makePlan(repo, head, {
    upstream: target.upstream,
    onto: target.onto,
    keepBase: options.keepBase,
    merges: options.rebaseMerges ?? false,
    updateRefs: options.updateRefs ?? false,
  });
  const steps = options.autosquash ? autosquash(plan.steps, plan.commits) : plan.steps;
  return { ...plan, steps, head };
}

/** Puts each correction after the commit whose title it repeats. */
function autosquash(steps: RebaseStep[], commits: RebaseCommit[]): RebaseStep[] {
  const subject = (step: RebaseStep) =>
    step.type === "pick"
      ? (commits.find(({ commit }) => commit.oid === step.commit)?.commit.subject ?? "")
      : "";
  const ordered: RebaseStep[] = [];
  for (const step of steps) {
    const own = subject(step);
    const target = own.replace(/^(?:(?:fixup|squash|amend)! )+/, "");
    const at = isAutomatic(own) ? ordered.findIndex((other) => subject(other) === target) : -1;
    if (at === -1 || step.type !== "pick") {
      ordered.push(step);
      continue;
    }
    let after = at + 1;
    while (["fixup", "squash"].includes(ordered[after]?.type ?? "")) after++;
    ordered.splice(
      after,
      0,
      own.startsWith("squash!")
        ? { type: "squash", commit: step.commit }
        : { type: "fixup", commit: step.commit, useMessage: own.startsWith("amend!") },
    );
  }
  return ordered;
}

function start(
  request: Request,
  steps: RebaseStep[],
  commits: RebaseCommit[],
  onto: string | null,
): OperationResult {
  const { repoId, options = {} } = request;
  const repo = openRepo(repoId);
  if (repo.summary.operations.length > 0) throw mockError("operationInProgress", "A rebase is in progress");
  const changes = repo.files.filter((file) => file.kind !== "untracked");
  if (changes.length > 0 && !options.autostash) {
    throw mockError("dirtyWorktree", "error: cannot rebase: You have unstaged changes.");
  }
  takeRestorePoint(repoId, "rebase", repo.summary.branch.name);
  return startSession(repoId, {
    kind: "rebase",
    steps,
    commits,
    // Without a starting point, on a commit of its own that the preview does not name.
    onto: onto ?? "",
    branch: repo.summary.branch.name,
    isForced:
      options.force || options.signoff || options.committerDateIsAuthorDate || options.resetAuthorDate,
    setAside: changes,
  });
}

/** Leaves the conflicts of the examples to the feature that owns them. */
const whenMine =
  (name: string, run: (args: { repoId: RepoId; options?: ContinueOptions }) => unknown): MockHandler =>
  async (args) => {
    if (sessionOf(args.repoId)?.kind !== "rebase") return conflicts[name]?.(args);
    await pause(150);
    return run(args);
  };

function series(repoId: RepoId, { from, to }: RevisionRange) {
  const repo = openRepo(repoId);
  const excluded = ancestors(repo, [resolve(repo, from).oid]);
  const own: string[] = [];
  for (
    let commit = resolve(repo, to);
    !excluded.has(commit.oid);
    commit = resolve(repo, commit.parents[0] ?? "")
  ) {
    own.unshift(commit.oid);
    if (commit.parents.length === 0) break;
  }
  return own.map((oid) => resolve(repo, oid)).filter(({ parents }) => parents.length < 2);
}

export const mockHandlers: MockHandlers = {
  rebase_plan: async (request: Request): Promise<RebasePlan> => {
    await pause(120);
    const { head, steps, commits } = planFor(request);
    return { head, steps, commits };
  },
  rebase_run: asOperation("rebase_run", async (request: Request) => {
    await pause(500);
    const { steps, commits, onto } = planFor(request);
    logCommand(request.repoId, ["rebase", request.target?.upstream ?? "--root"], { durationMs: 480 });
    const exec = request.options?.exec ?? [];
    const all = steps.flatMap((step) =>
      step.type === "pick"
        ? [step, ...exec.map((command): RebaseStep => ({ type: "exec", command }))]
        : [step],
    );
    return start(request, all, commits, onto);
  }),
  rebase_start: asOperation(
    "rebase_start",
    async (request: Request & { head: string; steps: RebaseStep[] }) => {
      await pause(400);
      const { head, commits, onto } = planFor(request);
      if (head !== request.head) throw mockError("staleDiff", "The branch moved since the plan was made.");
      logCommand(request.repoId, ["rebase", "--interactive", request.target?.upstream ?? "--root"], {
        durationMs: 390,
      });
      return start(request, request.steps, commits, onto);
    },
  ),
  rebase_state: ({ repoId }: { repoId: RepoId }) =>
    sessionOf(repoId) ? stateOfSession(repoId) : conflicts.rebase_state?.({ repoId }),
  rebase_edit_todo: ({ repoId, steps }: { repoId: RepoId; steps: RebaseStep[] }) => {
    const session = sessionOf(repoId);
    if (!session) throw mockError("noOperationInProgress", "No rebase in progress");
    session.todo = steps;
    changed(repoId, "operation");
  },
  rebase_continue: whenMine("rebase_continue", ({ repoId, options }) => {
    takeRestorePoint(repoId, "rebaseContinue");
    return continueSession(repoId, options?.message);
  }),
  rebase_skip: whenMine("rebase_skip", ({ repoId }) => {
    takeRestorePoint(repoId, "rebaseSkip");
    return skipStep(repoId);
  }),
  rebase_abort: whenMine("rebase_abort", ({ repoId }) => {
    takeRestorePoint(repoId, "rebaseAbort");
    endSession(repoId, true);
  }),
  rebase_quit: whenMine("rebase_quit", ({ repoId }) => endSession(repoId, false)),
  rebase_range_diff: async ({
    repoId,
    old,
    new: now,
  }: {
    repoId: RepoId;
    old: RevisionRange;
    new: RevisionRange;
  }): Promise<RangeDiffEntry[]> => {
    await pause(150);
    const repo = openRepo(repoId);
    const before = series(repoId, old);
    const after = series(repoId, now);
    const left = new Set(before);
    const entries = after.map((commit, i): RangeDiffEntry => {
      const same = [...left].find(({ oid, subject }) => oid === commit.oid || subject === commit.subject);
      if (same) left.delete(same);
      const isSame = same !== undefined && messageOf(same) === messageOf(commit);
      return {
        status: !same ? "added" : isSame ? "unchanged" : "modified",
        old: same ? { position: before.indexOf(same) + 1, oid: same.oid } : null,
        new: { position: i + 1, oid: commit.oid },
        subject: commit.subject,
        diff:
          same && !isSame
            ? ` @@ Commit message\n-    ${messageOf(resolve(repo, same.oid)).split("\n").join("\n-    ")}\n+    ${messageOf(commit).split("\n").join("\n+    ")}\n`
            : "",
      };
    });
    for (const commit of left) {
      const position = before.indexOf(commit) + 1;
      const at = entries.findIndex(({ old: other }) => other !== null && other.position > position);
      entries.splice(at === -1 ? entries.length : at, 0, {
        status: "removed",
        old: { position, oid: commit.oid },
        new: null,
        subject: commit.subject,
        diff: "",
      });
    }
    return entries;
  },
};
