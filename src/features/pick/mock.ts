import type { CherryPickOptions } from "@/bindings/CherryPickOptions";
import type { OperationResult } from "@/bindings/OperationResult";
import type { PickSource } from "@/bindings/PickSource";
import type { RevertOptions } from "@/bindings/RevertOptions";
import { asOperation, logCommand, type MockHandlers, mockError, pause } from "@/ipc/mock";
import { filesOf } from "@/ipc/mock/history";
import type { RepoId } from "@/ipc/types";
import {
  headOid,
  messageOf,
  moveBranch,
  openRepo,
  resolve,
  settle,
  takeRestorePoint,
  writeCommit,
} from "@/sequencer/mock";

interface Request {
  repoId: RepoId;
  source: PickSource;
  options?: CherryPickOptions & RevertOptions;
}

function run(kind: "cherryPick" | "revert") {
  return async ({ repoId, source, options = {} }: Request): Promise<OperationResult> => {
    await pause(350);
    const repo = openRepo(repoId);
    const names = source.type === "commits" ? source.revisions : [source.range.to];
    const commits = names.map((name) => resolve(repo, name));
    logCommand(repoId, [kind === "revert" ? "revert" : "cherry-pick", ...names], { durationMs: 45 });
    const merge = commits.find(({ parents }) => parents.length > 1);
    if (merge && options.mainline === undefined) {
      throw mockError(
        "mainlineRequired",
        `error: commit ${merge.oid} is a merge but no -m option was given.`,
      );
    }
    takeRestorePoint(repoId, kind, repo.summary.branch.name);
    if (options.noCommit) {
      const own = new Set(repo.files.map(({ path }) => path));
      const files = commits.flatMap(({ oid }) => filesOf(oid)).filter(({ path }) => !own.has(path));
      repo.files = [
        ...repo.files,
        ...new Map(
          files.map(({ path, originalPath, change }) => [
            path,
            {
              path,
              originalPath,
              kind: "tracked" as const,
              staged: change,
              unstaged: null,
              conflict: null,
              submodule: null,
            },
          ]),
        ).values(),
      ];
      settle(repoId);
      return { outcome: { type: "readyToCommit" }, output: "", autostashConflict: false };
    }
    let head = headOid(repo);
    for (const commit of commits) {
      const before =
        kind === "revert"
          ? `Revert "${commit.subject}"\n\nThis reverts commit ${commit.oid}.`
          : messageOf(commit);
      const origin = options.recordOrigin ? `\n\n(cherry picked from commit ${commit.oid})` : "";
      head = writeCommit(repo, {
        parents: [head],
        message: (options.message ?? before) + origin,
        files: filesOf(commit.oid),
        from: kind === "revert" ? undefined : commit,
      }).oid;
    }
    moveBranch(repo, repo.summary.branch.name, head);
    settle(repoId);
    return { outcome: { type: "completed", head }, output: "", autostashConflict: false };
  };
}

export const mockHandlers: MockHandlers = {
  pick_run: asOperation("pick_run", run("cherryPick")),
  pick_revert: asOperation("pick_revert", run("revert")),
};
