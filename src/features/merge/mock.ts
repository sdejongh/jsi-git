import type { MergeOptions } from "@/bindings/MergeOptions";
import type { MergePreview } from "@/bindings/MergePreview";
import type { OperationOutcome } from "@/bindings/OperationOutcome";
import type { OperationResult } from "@/bindings/OperationResult";
import type { RebaseOptions } from "@/bindings/RebaseOptions";
import type { RebaseTarget } from "@/bindings/RebaseTarget";
import { asOperation, logCommand, type MockHandlers, mockError, mockRepo, pause } from "@/ipc/mock";
import { conflicted, type MockRepo } from "@/ipc/mock/data";
import { filesOf, recordCommit } from "@/ipc/mock/history";
import {
  addCommit,
  ancestors,
  findCommit,
  headOf,
  moveHead,
  moveLabel,
  newOid,
  refsChanged,
  tipOf,
} from "@/ipc/mock/refs";
import { restorePoint } from "@/ipc/mock/worktree";
import type { RepoId } from "@/ipc/types";

type Repo = { repoId: RepoId };

const shortName = (revision: string) => revision.replace(/^refs\/(heads|remotes|tags)\//, "");
/** The branch whose changes never agree with the others. */
const conflicting = (revision: string) => /(^|\/)audit-log$/.test(revision);
const contested = ["src/audit/writer.rs", "src/routes/mod.rs"];

/** The commits of `tip` that `base` does not have, newest first. */
function missing(repo: MockRepo, tip: string, base: string) {
  const own = ancestors(repo, tip);
  const known = ancestors(repo, base);
  return repo.commits.filter((commit) => own.has(commit.oid) && !known.has(commit.oid));
}

function preview({ repoId, revisions }: Repo & { revisions: string[] }): MergePreview {
  const repo = mockRepo(repoId);
  const head = headOf(repo);
  const tips = revisions.map((revision) => findCommit(repo, revision));
  const incoming = tips.flatMap((tip) => missing(repo, tip.oid, head.oid));
  const index = revisions.findIndex((revision, i) => {
    const tip = tips[i];
    return conflicting(revision) && tip && missing(repo, tip.oid, head.oid).length > 0;
  });
  const isForward = tips.length === 1 && missing(repo, head.oid, tips[0]?.oid ?? "").length === 0;
  const result = isForward ? (tips[0]?.oid ?? head.oid) : newOid();
  if (!isForward) {
    const files = new Map(
      incoming
        .slice(0, 40)
        .flatMap((commit) => filesOf(commit.oid).map((file) => [file.path, file] as const)),
    );
    recordCommit(result, { files: [...files.values()] });
  }
  return {
    relation: incoming.length === 0 ? "upToDate" : isForward ? "fastForward" : "diverged",
    conflicts:
      index === -1 ? [] : contested.map((path) => ({ path, kind: "bothModified", cause: null, related: [] })),
    conflictingRevision: index === -1 ? null : index,
    result,
  };
}

function defaultMessage({ repoId, revisions }: Repo & { revisions: string[] }): string {
  const { branches } = mockRepo(repoId);
  const names = revisions.map((revision) => `'${shortName(revision)}'`);
  const current = branches.local.find((branch) => branch.isHead)?.name;
  const into = current && current !== "main" ? ` into ${current}` : "";
  return `Merge ${names.length > 1 ? "branches" : "branch"} ${names.join(" and ")}${into}\n`;
}

const result = (outcome: OperationOutcome): OperationResult => ({
  outcome,
  autostashConflict: false,
  output: "",
});

async function merge(
  args: Repo & { revisions: string[]; options: MergeOptions | null },
): Promise<OperationResult> {
  const { repoId, revisions, options } = args;
  const repo = mockRepo(repoId);
  const { relation, conflicts } = preview(args);
  await pause(400);
  const command = ["merge", ...(options?.squash ? ["--squash"] : []), ...revisions.map(shortName)];
  if (relation === "upToDate") {
    logCommand(repoId, command);
    return result({ type: "upToDate" });
  }
  if (options?.fastForward === "only" && relation !== "fastForward") {
    const error = mockError("divergentBranches", "fatal: Not possible to fast-forward, aborting.");
    logCommand(repoId, command, { error });
    throw error;
  }
  restorePoint(repoId, "merge", revisions.map(shortName).join(", "));
  const head = headOf(repo);
  const tips = revisions.map((revision) => findCommit(repo, revision).oid);
  if (conflicts.length > 0) {
    if (tips.length > 1) {
      throw mockError("conflict", "Automated merge did not work.\nShould not be doing an octopus.");
    }
    repo.files = [...repo.files, ...conflicts.map(({ path, kind }) => conflicted(path, kind))];
    repo.summary.conflicts = conflicts.length;
    repo.summary.operations = [
      { kind: "merge", commits: tips, branch: null, step: null, total: null, onto: null },
    ];
    logCommand(repoId, command, { error: mockError("conflict", "Automatic merge failed; fix conflicts.") });
    refsChanged(repoId, "status", "operation");
    return result({
      type: "stopped",
      reason: "conflicts",
      commit: null,
      conflicts: conflicts.map(({ path }) => path),
    });
  }
  logCommand(repoId, command, { durationMs: 88 });
  if (options?.squash || options?.noCommit) {
    const files = new Map(
      missing(repo, tips[0] ?? "", head.oid).flatMap((commit) =>
        filesOf(commit.oid).map((file) => [file.path, file] as const),
      ),
    );
    repo.files = [
      ...repo.files.filter((file) => !files.has(file.path)),
      ...[...files.values()].map((file) => ({
        path: file.path,
        originalPath: file.originalPath,
        kind: "tracked" as const,
        staged: file.change,
        unstaged: null,
        conflict: null,
        submodule: null,
      })),
    ];
    refsChanged(repoId, "status");
    return result({ type: "readyToCommit" });
  }
  const isForward = relation === "fastForward" && options?.fastForward !== "never";
  const [subject = ""] = (options?.message ?? defaultMessage(args)).split("\n");
  const next = isForward ? findCommit(repo, tips[0] ?? "") : addCommit(repo, [head.oid, ...tips], subject);
  moveHead(repoId, next);
  refsChanged(repoId, "status");
  return result({ type: "completed", head: next.oid });
}

async function rebase({
  repoId,
  target,
  options,
}: Repo & { target: RebaseTarget | null; options: RebaseOptions | null }): Promise<OperationResult> {
  const repo = mockRepo(repoId);
  if (repo.files.some((file) => file.kind === "tracked") && !options?.autostash) {
    throw mockError("dirtyWorktree", "error: cannot rebase: You have unstaged changes.");
  }
  await pause(500);
  restorePoint(repoId, "rebase", target?.branch ?? null);
  const { local } = repo.branches;
  if (target?.branch) {
    for (const branch of local) {
      if (branch.isHead) branch.worktree = null;
      branch.isHead = branch.name === target.branch;
      if (branch.isHead) branch.worktree = repo.repo.path;
    }
  }
  const head = headOf(repo);
  const base = findCommit(repo, target?.onto ?? target?.upstream ?? "HEAD");
  const moved = missing(repo, head.oid, base.oid).filter((commit) => commit.parents.length === 1);
  let tip = base;
  for (const commit of moved.reverse()) {
    const files = filesOf(commit.oid);
    tip = addCommit(repo, [tip.oid], commit.subject);
    recordCommit(tip.oid, { files: files });
  }
  moveHead(repoId, tip);
  for (const branch of local) moveLabel(repo, "localBranch", branch.name, branch.tip.oid);
  logCommand(repoId, [
    "rebase",
    shortName(target?.upstream ?? ""),
    ...(target?.branch ? [target.branch] : []),
  ]);
  refsChanged(repoId, "status");
  return result({ type: "completed", head: tipOf(tip).oid });
}

export const mockHandlers: MockHandlers = {
  merge_run: asOperation("merge_run", merge),
  merge_preview: preview,
  merge_default_message: defaultMessage,
  rebase_run: asOperation("rebase_run", rebase),
};
