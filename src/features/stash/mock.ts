import type { RestoreOptions } from "@/bindings/RestoreOptions";
import type { StashApplyOutcome } from "@/bindings/StashApplyOutcome";
import type { StashDetail } from "@/bindings/StashDetail";
import type { StashPushOptions } from "@/bindings/StashPushOptions";
import type { StashRef } from "@/bindings/StashRef";
import { asOperation, logCommand, type MockHandlers, mockError, mockRepo, pause } from "@/ipc/mock";
import type { MockRepo } from "@/ipc/mock/data";
import { filesOf, recordCommit } from "@/ipc/mock/history";
import { findCommit, headOf, moveLabel, newOid, refsChanged } from "@/ipc/mock/refs";
import { restorePoint } from "@/ipc/mock/worktree";
import type { FileStatus, RepoId, StashEntry } from "@/ipc/types";

type Repo = { repoId: RepoId };
type One = Repo & { stash: StashRef };

interface Content {
  files: FileStatus[];
  indexCommit: string;
  untrackedCommit: string | null;
}

/** What each stash holds, by the id of its commit. */
const contents = new Map<string, Content>();

const status = (
  path: string,
  staged: FileStatus["staged"],
  unstaged: FileStatus["unstaged"],
): FileStatus => ({
  path,
  originalPath: null,
  kind: staged || unstaged ? "tracked" : "untracked",
  staged,
  unstaged,
  conflict: null,
  submodule: null,
});

const isUntracked = (file: FileStatus) => file.kind === "untracked";
const change = (file: FileStatus) => ({
  path: file.path,
  originalPath: file.originalPath,
  change: file.unstaged ?? file.staged ?? ("added" as const),
  oldMode: isUntracked(file) ? null : "100644",
  newMode: "100644",
  oldOid: null,
  newOid: null,
  additions: 3 + (file.path.length % 9),
  deletions: isUntracked(file) ? 0 : file.path.length % 5,
  isSubmodule: false,
});

function keep(oid: string, files: FileStatus[]): Content {
  const content: Content = {
    files,
    indexCommit: newOid(),
    untrackedCommit: files.some(isUntracked) ? newOid() : null,
  };
  contents.set(oid, content);
  recordCommit(oid, { files: files.filter((file) => !isUntracked(file)).map(change) });
  recordCommit(content.indexCommit, { files: files.filter((file) => file.staged).map(change) });
  if (content.untrackedCommit)
    recordCommit(content.untrackedCommit, { files: files.filter(isUntracked).map(change) });
  return content;
}

function contentOf(entry: StashEntry): Content {
  const known = contents.get(entry.oid);
  if (known) return known;
  const [first, ...others] = filesOf(entry.oid).map((file) => file.path);
  return keep(entry.oid, [
    status(first ?? "src/config.rs", "modified", "modified"),
    ...others.map((path) => status(path, null, "modified")),
    ...(entry.hasUntracked ? [status("notes/sliding window.md", null, null)] : []),
  ]);
}

function find(repo: MockRepo, { index, oid }: StashRef): StashEntry {
  const entry = repo.stashes[index];
  if (entry?.oid !== oid) throw mockError("staleDiff", "The list of stashes changed since it was read.");
  return entry;
}

const numbered = (stashes: StashEntry[]) => stashes.map((entry, index) => ({ ...entry, index }));

function show({ repoId, stash }: One): StashDetail {
  const entry = find(mockRepo(repoId), stash);
  const { files, indexCommit, untrackedCommit } = contentOf(entry);
  return {
    entry,
    indexCommit,
    untrackedCommit,
    files: files.filter((file) => !isUntracked(file)).map(change),
    staged: files.filter((file) => file.staged).map(change),
    untracked: files.filter(isUntracked).map(change),
  };
}

function push({ repoId, options }: Repo & { options: StashPushOptions | null }): StashRef | null {
  const repo = mockRepo(repoId);
  const { message, paths, includeUntracked, stagedOnly } = options ?? {};
  const taken = repo.files.filter((file) => {
    if (paths && !paths.includes(file.path)) return false;
    if (isUntracked(file)) return Boolean(includeUntracked) && !stagedOnly;
    return stagedOnly ? file.staged !== null : true;
  });
  if (taken.length === 0) return null;
  const head = headOf(repo);
  const branch = repo.summary.branch.name;
  const oid = newOid();
  keep(oid, taken);
  repo.stashes = numbered([
    {
      index: 0,
      oid,
      message: message
        ? `On ${branch}: ${message}`
        : `WIP on ${branch}: ${head.oid.slice(0, 7)} ${head.subject}`,
      branch,
      base: head.oid,
      time: Math.floor(Date.now() / 1000),
      hasUntracked: taken.some(isUntracked),
    },
    ...repo.stashes,
  ]);
  repo.files = repo.files.filter((file) => !taken.includes(file));
  logCommand(repoId, [
    "stash",
    "push",
    ...(includeUntracked ? ["--include-untracked"] : []),
    ...(message ? ["--message", message] : []),
  ]);
  refsChanged(repoId, "status", "stash");
  return { index: 0, oid };
}

/** Untracked files that exist already block; the others are added to the changes. */
function put(repo: MockRepo, entry: StashEntry): StashApplyOutcome {
  const { files } = contentOf(entry);
  const present = new Map(repo.files.map((file) => [file.path, file]));
  const blocked = files.filter((file) => present.get(file.path)?.unstaged).map((file) => file.path);
  if (blocked.length > 0) return { type: "blocked", files: blocked };
  repo.files = [...repo.files, ...files.filter((file) => !present.has(file.path))];
  return { type: "applied" };
}

function apply(drop: boolean) {
  return async ({ repoId, stash }: One): Promise<StashApplyOutcome> => {
    const repo = mockRepo(repoId);
    const entry = find(repo, stash);
    await pause(200);
    restorePoint(repoId, drop ? "stashPop" : "stashApply", entry.message);
    const outcome = put(repo, entry);
    if (outcome.type !== "applied") repo.undo.shift();
    else if (drop) repo.stashes = numbered(repo.stashes.filter((item) => item !== entry));
    logCommand(repoId, ["stash", drop ? "pop" : "apply", `stash@{${entry.index}}`]);
    refsChanged(repoId, "status", "stash");
    return outcome;
  };
}

export const mockHandlers: MockHandlers = {
  stash_show: show,
  stash_push: asOperation("stash_push", push),
  stash_apply: asOperation("stash_apply", apply(false)),
  stash_pop: asOperation("stash_pop", apply(true)),
  stash_branch: asOperation("stash_branch", ({ repoId, stash, name }: One & { name: string }) => {
    const repo = mockRepo(repoId);
    const entry = find(repo, stash);
    if (repo.branches.local.some((branch) => branch.name === name)) {
      throw mockError("alreadyExists", `fatal: a branch named '${name}' already exists`);
    }
    if (repo.files.some((file) => file.kind === "tracked")) {
      throw mockError("dirtyWorktree", "error: Your local changes would be overwritten by checkout");
    }
    restorePoint(repoId, "stashBranch", name);
    const { subject, author, oid, committer } = findCommit(repo, entry.base);
    for (const branch of repo.branches.local) {
      if (branch.isHead) branch.worktree = null;
      branch.isHead = false;
    }
    const tip = { oid, subject, authorName: author.name, time: committer.time };
    const fullName = `refs/heads/${name}`;
    repo.branches.local.push({ name, fullName, isHead: true, upstream: null, worktree: repo.repo.path, tip });
    for (const branch of repo.branches.local) moveLabel(repo, "localBranch", branch.name, branch.tip.oid);
    const outcome = put(repo, entry);
    repo.stashes = numbered(repo.stashes.filter((item) => item !== entry));
    logCommand(repoId, ["stash", "branch", name, `stash@{${entry.index}}`]);
    refsChanged(repoId, "status", "stash");
    return outcome;
  }),
  stash_drop: ({ repoId, stash }: One) => {
    const repo = mockRepo(repoId);
    const entry = find(repo, stash);
    restorePoint(repoId, "stashDrop", entry.message);
    repo.stashes = numbered(repo.stashes.filter((item) => item !== entry));
    logCommand(repoId, ["stash", "drop", `stash@{${entry.index}}`]);
    refsChanged(repoId, "stash");
  },
  stash_clear: ({ repoId }: Repo) => {
    const repo = mockRepo(repoId);
    const all = repo.stashes;
    restorePoint(repoId, "stashClear", null);
    repo.stashes = [];
    logCommand(repoId, ["stash", "clear"]);
    refsChanged(repoId, "stash");
    return all;
  },
  stash_rename: ({ repoId, stash, message }: One & { message: string }): StashRef => {
    const repo = mockRepo(repoId);
    const entry = find(repo, stash);
    restorePoint(repoId, "stashRename", entry.message);
    const renamed = { ...entry, message };
    repo.stashes = numbered([renamed, ...repo.stashes.filter((item) => item !== entry)]);
    logCommand(repoId, ["stash", "store", "--message", message, entry.oid]);
    refsChanged(repoId, "stash");
    return { index: 0, oid: entry.oid };
  },
  restore_paths: ({ repoId, paths, options }: Repo & { paths: string[]; options: RestoreOptions }) => {
    const repo = mockRepo(repoId);
    restorePoint(repoId, "restore", paths.length === 1 ? (paths[0] ?? null) : null);
    const kept = repo.files.filter((file) => !paths.includes(file.path));
    repo.files = [...kept, ...paths.map((path) => status(path, null, "modified"))];
    logCommand(repoId, ["restore", `--source=${options.source ?? "HEAD"}`, "--worktree", "--", ...paths]);
    refsChanged(repoId, "status");
  },
};
