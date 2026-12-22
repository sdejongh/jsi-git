import type { IgnoreFile } from "@/bindings/IgnoreFile";
import type { PartialChange } from "@/bindings/PartialChange";
import type { RemoveOptions } from "@/bindings/RemoveOptions";
import type { Status } from "@/bindings/Status";
import type { StatusOptions } from "@/bindings/StatusOptions";
import { changed, logCommand, type MockHandlers, mockRepo, pause } from "@/ipc/mock";
import type { DiffRequest } from "@/ipc/mock/diffs";
import {
  addRule,
  capture,
  explain,
  moveLines,
  movePaths,
  removeEntry,
  renameEntry,
  restorePoint,
  statusFiles,
  sync,
  treeOf,
  worktreeDiff,
} from "@/ipc/mock/worktree";
import type { RepoId } from "@/ipc/types";

interface OnPaths {
  repoId: RepoId;
  paths: string[];
}
interface OnLines {
  repoId: RepoId;
  change: PartialChange;
}

const nameOf = (paths: readonly string[]) => (paths.length === 1 ? paths[0] : `${paths.length} files`);

const ignoreSource = (file: IgnoreFile) =>
  file.type === "gitignore"
    ? `${file.directory ? `${file.directory}/` : ""}.gitignore`
    : file.type === "exclude"
      ? ".git/info/exclude"
      : "/home/robin/.config/git/ignore";

export const mockHandlers: MockHandlers = {
  status_get: ({ repoId, options }: { repoId: RepoId; options?: StatusOptions }): Status => {
    const { summary, stashes } = mockRepo(repoId);
    return {
      branch: {
        name: summary.branch,
        oid: summary.headSha,
        upstream: summary.upstream,
        upstreamGone: false,
        ahead: summary.ahead,
        behind: summary.behind,
      },
      stashCount: stashes.length,
      files: statusFiles(repoId, options?.ignored),
    };
  },
  diff_file: ({ repoId, ...request }: { repoId: RepoId } & DiffRequest) => {
    logCommand(
      repoId,
      ["diff", ...(request.target.type === "staged" ? ["--cached"] : []), "--", request.path],
      11,
    );
    return worktreeDiff(repoId, request);
  },

  stage_paths: ({ repoId, paths }: OnPaths) => {
    logCommand(repoId, ["add", "--all", "--pathspec-from-file=-"], 14);
    movePaths(repoId, "stage", paths);
  },
  stage_all: ({ repoId }: { repoId: RepoId }) => {
    logCommand(repoId, ["add", "--all"], 19);
    movePaths(repoId, "stage", "all");
  },
  stage_lines: ({ repoId, change }: OnLines) => {
    logCommand(repoId, ["apply", "--cached", "-"], 12);
    moveLines(repoId, "stage", change);
  },
  unstage_paths: ({ repoId, paths }: OnPaths) => {
    logCommand(repoId, ["reset", "--quiet", "--pathspec-from-file=-"], 14);
    movePaths(repoId, "unstage", paths);
  },
  unstage_all: ({ repoId }: { repoId: RepoId }) => {
    logCommand(repoId, ["reset", "--quiet"], 17);
    movePaths(repoId, "unstage", "all");
  },
  unstage_lines: ({ repoId, change }: OnLines) => {
    logCommand(repoId, ["apply", "--cached", "--reverse", "-"], 12);
    moveLines(repoId, "unstage", change);
  },
  discard_paths: ({ repoId, paths, staged }: OnPaths & { staged: boolean }) => {
    restorePoint(repoId, `Discard ${nameOf(paths)}`);
    logCommand(repoId, ["restore", ...(staged ? ["--staged"] : []), "--worktree", "--", ...paths], 21);
    movePaths(repoId, staged ? "discardStaged" : "discard", paths);
  },
  discard_lines: ({ repoId, change }: OnLines) => {
    restorePoint(repoId, `Discard lines of ${change.path}`);
    logCommand(repoId, ["apply", "--reverse", "-"], 12);
    moveLines(repoId, "discard", change);
  },

  file_rename: ({ repoId, from, to }: { repoId: RepoId; from: string; to: string }) => {
    restorePoint(repoId, `Rename ${from}`);
    logCommand(repoId, ["mv", "--", from, to], 13);
    renameEntry(repoId, from, to);
  },
  file_remove: ({ repoId, paths, options }: OnPaths & { options?: RemoveOptions }) => {
    restorePoint(repoId, `Delete ${nameOf(paths)}`);
    logCommand(repoId, ["rm", ...(options?.keepFiles ? ["--cached"] : []), "--", ...paths], 13);
    for (const path of paths) removeEntry(repoId, path, options?.keepFiles ?? false);
  },
  file_intent_to_add: ({ repoId, paths }: OnPaths) => {
    logCommand(repoId, ["add", "--intent-to-add", "--", ...paths], 9);
    for (const entry of mockRepo(repoId).status) {
      if (paths.includes(entry.path) && entry.worktree === "untracked") entry.worktree = "added";
    }
    sync(repoId);
  },
  file_flags: ({ repoId }: { repoId: RepoId }) => treeOf(mockRepo(repoId)).flags,
  file_set_flags: ({
    repoId,
    paths,
    ...flags
  }: OnPaths & { assumeUnchanged?: boolean; skipWorktree?: boolean }) => {
    const tree = treeOf(mockRepo(repoId));
    for (const path of paths) {
      const own = tree.flags.find((item) => item.path === path) ?? {
        path,
        assumeUnchanged: false,
        skipWorktree: false,
      };
      const next = {
        path,
        assumeUnchanged: flags.assumeUnchanged ?? own.assumeUnchanged,
        skipWorktree: flags.skipWorktree ?? own.skipWorktree,
      };
      tree.flags = tree.flags.filter((item) => item !== own);
      if (next.assumeUnchanged || next.skipWorktree) tree.flags.push(next);
    }
    logCommand(repoId, ["update-index", "--", ...paths], 8);
    sync(repoId);
  },
  ignore_add: ({ repoId, file, pattern }: { repoId: RepoId; file: IgnoreFile; pattern: string }) =>
    addRule(repoId, ignoreSource(file), pattern),
  ignore_explain: ({ repoId, paths }: OnPaths) => paths.map((path) => explain(repoId, path)),

  app_open_editor: () => null,
  app_reveal_file: () => null,

  // Those of the shell only move entries. Here, what this session discarded really comes back.
  undo_undo: async ({ repoId }: { repoId: RepoId }) => {
    const repo = mockRepo(repoId);
    const { restores } = treeOf(repo);
    await pause(200);
    const entry = repo.undo.shift();
    if (entry) {
      const restore = restores.get(entry.id);
      if (restore) {
        restores.set(entry.id, capture(repo));
        restore();
      }
      repo.redo.unshift(entry);
    }
    changed(repoId, "refs", "status", "stash", "operation");
  },
  undo_redo: async ({ repoId }: { repoId: RepoId }) => {
    const repo = mockRepo(repoId);
    const { restores } = treeOf(repo);
    await pause(200);
    const entry = repo.redo.shift();
    if (entry) {
      const restore = restores.get(entry.id);
      if (restore) {
        restores.set(entry.id, capture(repo));
        restore();
      }
      repo.undo.unshift(entry);
    }
    changed(repoId, "refs", "status", "stash", "operation");
  },
};
