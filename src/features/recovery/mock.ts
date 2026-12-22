import type { ExpireOptions } from "@/bindings/ExpireOptions";
import type { LostCommit } from "@/bindings/LostCommit";
import type { ReflogEntry } from "@/bindings/ReflogEntry";
import type { UndoOutcome } from "@/bindings/UndoOutcome";
import type { UndoPreview } from "@/bindings/UndoPreview";
import { mockHandlers as conflicts } from "@/features/conflicts/mock";
import {
  asOperation,
  changed,
  logCommand,
  type MockHandler,
  type MockHandlers,
  mockError,
  playProgress,
  undoEntry,
} from "@/ipc/mock";
import { baseHandlers } from "@/ipc/mock/handlers";
import type { RepoId } from "@/ipc/types";
import {
  compareState,
  createBranch,
  hasState,
  lostCommits,
  movesOf,
  openRepo,
  restoreState,
  subjectOfCommit,
  takeRestorePoint,
} from "@/sequencer/mock";

type Repo = { repoId: RepoId };
type Ref = Repo & { reference?: string | null };

function listOf({ repoId, reference }: Ref) {
  const list = movesOf(repoId).get(reference === "HEAD" ? "" : (reference ?? ""));
  return list ?? [];
}

const refuse = (what: string) => mockError("confirmationRequired", `${what} cannot be undone`);

/** What the entries of the sequencer changed comes back too. The others only change the lists. */
const withState =
  (name: "undo_undo" | "undo_redo"): MockHandler =>
  async (args: Repo) => {
    const repo = openRepo(args.repoId);
    const target = (name === "undo_undo" ? repo.undo : repo.redo)[0];
    const result = (await baseHandlers[name]?.(args)) as UndoOutcome;
    if (!target || !hasState(target) || result.type !== "done") return result;
    const entry = [...repo.undo, ...repo.redo].find(({ id }) => id === result.redo);
    restoreState(args.repoId, target, entry);
    return result;
  };

export const mockHandlers: MockHandlers = {
  reflog_entries: ({
    skip = 0,
    limit = 200,
    ...ref
  }: Ref & { skip?: number; limit?: number }): ReflogEntry[] =>
    listOf(ref)
      .map((move, index) => ({
        ...move,
        index,
        name: "Robin Mercier",
        email: "robin@example.org",
        subject: subjectOfCommit(ref.repoId, move.oid),
      }))
      .slice(skip, skip + limit),
  reflog_lost_commits: asOperation(
    "reflog_lost_commits",
    async ({ repoId, limit = 500, opId }: Repo & { limit?: number; opId: string }): Promise<LostCommit[]> => {
      await playProgress(opId, repoId, ["Checking objects"], 1500);
      logCommand(repoId, ["fsck", "--lost-found", "--no-dangling"], { durationMs: 1480 });
      const lost = lostCommits(repoId);
      const parents = new Set(lost.flatMap((commit) => commit.parents));
      const seen = new Set([...movesOf(repoId).values()].flatMap((list) => list.map(({ oid }) => oid)));
      return lost.slice(0, limit).map(({ oid, parents: own, committer, subject }) => ({
        oid,
        parents: own,
        authorName: committer.name,
        time: committer.time,
        subject,
        isTip: !parents.has(oid),
        inReflog: seen.has(oid),
      }));
    },
  ),
  reflog_recover: ({ repoId, commit, branch }: Repo & { commit: string; branch: string }) => {
    openRepo(repoId);
    logCommand(repoId, ["branch", branch, commit], { durationMs: 9 });
    takeRestorePoint(repoId, "branchCreate", branch);
    createBranch(repoId, branch, commit);
  },
  reflog_expire: ({
    repoId,
    options = {},
    confirmed,
  }: Repo & { options?: ExpireOptions; confirmed?: boolean }) => {
    if (!confirmed) throw refuse("git reflog expire");
    const all = movesOf(repoId);
    const { expire, reference } = options;
    const age = expire?.type === "all" ? 0 : expire?.type === "olderThanDays" ? expire.days : 90;
    const limit = Date.now() / 1000 - age * 86_400;
    for (const [ref, list] of all) {
      if (reference !== undefined && ref !== reference) continue;
      all.set(ref, expire?.type === "never" ? list : list.filter(({ time }) => time > limit));
    }
    changed(repoId, "refs");
  },
  reflog_delete_entry: ({ index, confirmed, ...ref }: Ref & { index: number; confirmed?: boolean }) => {
    if (!confirmed) throw refuse("git reflog delete");
    listOf(ref).splice(index, 1);
    changed(ref.repoId, "refs");
  },

  undo_preview: ({ repoId, undoId }: Repo & { undoId: string }): UndoPreview => {
    const repo = openRepo(repoId);
    const entry = [...repo.undo, ...repo.redo, ...repo.reverted].find(({ id }) => id === undoId);
    if (!entry) throw mockError("invalidInput", "Unknown restore point");
    const { refs, files } = compareState(repoId, entry);
    const conflicts = entry === repo.undo[0] ? [] : refs.map((name) => ({ type: "ref" as const, name }));
    return { entry, conflicts, refs, written: files, deleted: [] };
  },
  undo_undo: withState("undo_undo"),
  undo_redo: withState("undo_redo"),
  undo_restore: async (args: Repo & { undoId: string; force: boolean }): Promise<UndoOutcome> => {
    const { repoId, undoId, force } = args;
    const repo = openRepo(repoId);
    const target = [...repo.undo, ...repo.redo, ...repo.reverted].find(({ id }) => id === undoId);
    if (!target || !hasState(target)) {
      return ((await conflicts.undo_restore?.(args)) as UndoOutcome) ?? { type: "done", redo: null };
    }
    if (target !== repo.undo[0] && !force) {
      const names = compareState(repoId, target).refs;
      return { type: "changedSince", conflicts: names.map((name) => ({ type: "ref", name })) };
    }
    const entry = { ...undoEntry("undo", null), reverts: target.id };
    repo.undo.unshift(entry);
    restoreState(repoId, target, entry);
    return { type: "done", redo: entry.id };
  },
};
