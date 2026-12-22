import type { FileChange } from "@/bindings/FileChange";
import type { ResetMode } from "@/bindings/ResetMode";
import { asOperation, logCommand, type MockHandlers, mockError, pause } from "@/ipc/mock";
import { filesOf } from "@/ipc/mock/history";
import type { FileStatus, RepoId } from "@/ipc/types";
import {
  ancestors,
  headOid,
  moveBranch,
  openRepo,
  resolve,
  settle,
  takeRestorePoint,
} from "@/sequencer/mock";
import { blockingFiles } from "./modes";

/** What the commits that leave the branch changed. */
function changesSince(repoId: RepoId, oid: string): FileChange[] {
  const repo = openRepo(repoId);
  const kept = ancestors(repo, [oid]);
  const files = new Map<string, FileChange>();
  for (const id of ancestors(repo, [headOid(repo)])) {
    if (!kept.has(id)) for (const file of filesOf(id)) files.set(file.path, file);
  }
  return [...files.values()];
}

const asStatus = ({ path, originalPath, change }: FileChange, isStaged: boolean): FileStatus => ({
  path,
  originalPath: isStaged ? originalPath : null,
  kind: change === "added" && !isStaged ? "untracked" : "tracked",
  staged: isStaged ? change : null,
  unstaged: isStaged || change === "added" ? null : change === "renamed" ? "modified" : change,
  conflict: null,
  submodule: null,
});

export const mockHandlers: MockHandlers = {
  reset_run: asOperation(
    "reset_run",
    async ({ repoId, mode, target = "HEAD" }: { repoId: RepoId; mode: ResetMode; target?: string }) => {
      await pause(250);
      const repo = openRepo(repoId);
      const { oid } = resolve(repo, target);
      const changes = changesSince(repoId, oid);
      logCommand(repoId, ["reset", `--${mode}`, oid.slice(0, 8)], { durationMs: 31 });
      const [blocking] = blockingFiles(
        mode,
        repo.files,
        changes.map(({ path }) => path),
      );
      if (blocking) {
        throw mockError("dirtyWorktree", `error: Entry '${blocking}' not uptodate. Cannot merge.`);
      }
      takeRestorePoint(repoId, "reset", repo.summary.branch.name);
      const own = new Set(repo.files.map(({ path }) => path));
      const incoming = changes.filter(({ path }) => !own.has(path));
      const untracked = repo.files.filter(({ kind }) => kind === "untracked");
      if (mode === "soft") repo.files = [...repo.files, ...incoming.map((file) => asStatus(file, true))];
      else if (mode === "mixed") {
        repo.files = [
          ...repo.files.map((file) => ({
            ...file,
            staged: null,
            kind: file.staged === "added" ? ("untracked" as const) : file.kind,
            unstaged: file.staged === "added" ? null : (file.unstaged ?? file.staged),
          })),
          ...incoming.map((file) => asStatus(file, false)),
        ];
      } else if (mode === "hard") repo.files = untracked;
      else if (mode === "merge") repo.files = repo.files.filter((file) => file.staged === null);
      moveBranch(repo, repo.summary.branch.name, oid);
      settle(repoId, mode === "hard" || mode === "merge" ? { operations: [] } : {});
    },
  ),
};
