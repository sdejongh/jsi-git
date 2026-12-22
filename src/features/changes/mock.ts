import type { IgnoreFile } from "@/bindings/IgnoreFile";
import type { PartialChange } from "@/bindings/PartialChange";
import type { RemoveOptions } from "@/bindings/RemoveOptions";
import type { Status } from "@/bindings/Status";
import type { StatusOptions } from "@/bindings/StatusOptions";
import { logCommand, type MockHandlers, mockRepo } from "@/ipc/mock";
import {
  addRule,
  explain,
  moveLines,
  movePaths,
  removeEntry,
  renameEntry,
  restorePoint,
  statusFiles,
  sync,
  treeOf,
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

const detailOf = (paths: readonly string[]) => (paths.length === 1 ? (paths[0] ?? null) : null);

const ignoreSource = (file: IgnoreFile) =>
  file.type === "gitignore"
    ? `${file.directory ? `${file.directory}/` : ""}.gitignore`
    : file.type === "exclude"
      ? ".git/info/exclude"
      : "/home/robin/.config/git/ignore";

export const mockHandlers: MockHandlers = {
  status_get: ({ repoId, options }: { repoId: RepoId; options?: StatusOptions }): Status => {
    logCommand(repoId, ["status", "--porcelain=v2", "--branch", "-z"], { durationMs: 18, isInternal: true });
    const { summary } = mockRepo(repoId);
    return {
      branch: summary.branch,
      stashCount: summary.stashCount,
      files: statusFiles(repoId, options?.ignored),
    };
  },

  stage_paths: ({ repoId, paths }: OnPaths) => {
    logCommand(repoId, ["add", "--all", "--pathspec-from-file=-"], { durationMs: 14 });
    movePaths(repoId, "stage", paths);
  },
  stage_all: ({ repoId }: { repoId: RepoId }) => {
    logCommand(repoId, ["add", "--all"], { durationMs: 19 });
    movePaths(repoId, "stage", "all");
  },
  stage_lines: ({ repoId, change }: OnLines) => {
    logCommand(repoId, ["apply", "--cached", "-"], { durationMs: 12 });
    moveLines(repoId, "stage", change);
  },
  unstage_paths: ({ repoId, paths }: OnPaths) => {
    logCommand(repoId, ["reset", "--quiet", "--pathspec-from-file=-"], { durationMs: 14 });
    movePaths(repoId, "unstage", paths);
  },
  unstage_all: ({ repoId }: { repoId: RepoId }) => {
    logCommand(repoId, ["reset", "--quiet"], { durationMs: 17 });
    movePaths(repoId, "unstage", "all");
  },
  unstage_lines: ({ repoId, change }: OnLines) => {
    logCommand(repoId, ["apply", "--cached", "--reverse", "-"], { durationMs: 12 });
    moveLines(repoId, "unstage", change);
  },
  discard_paths: ({ repoId, paths, staged }: OnPaths & { staged: boolean }) => {
    restorePoint(repoId, "discard", detailOf(paths));
    logCommand(repoId, ["restore", ...(staged ? ["--staged"] : []), "--worktree", "--", ...paths], {
      durationMs: 21,
    });
    movePaths(repoId, staged ? "discardStaged" : "discard", paths);
  },
  discard_lines: ({ repoId, change }: OnLines) => {
    restorePoint(repoId, "discard", change.path);
    logCommand(repoId, ["apply", "--reverse", "-"], { durationMs: 12 });
    moveLines(repoId, "discard", change);
  },

  file_rename: ({ repoId, from, to }: { repoId: RepoId; from: string; to: string }) => {
    restorePoint(repoId, "fileRename", from);
    logCommand(repoId, ["mv", "--", from, to], { durationMs: 13 });
    renameEntry(repoId, from, to);
  },
  file_remove: ({ repoId, paths, options }: OnPaths & { options?: RemoveOptions }) => {
    restorePoint(repoId, "fileRemove", detailOf(paths));
    logCommand(repoId, ["rm", ...(options?.keepFiles ? ["--cached"] : []), "--", ...paths], {
      durationMs: 13,
    });
    for (const path of paths) removeEntry(repoId, path, options?.keepFiles ?? false);
  },
  file_intent_to_add: ({ repoId, paths }: OnPaths) => {
    logCommand(repoId, ["add", "--intent-to-add", "--", ...paths], { durationMs: 9 });
    const repo = mockRepo(repoId);
    repo.files = repo.files.map((file) =>
      paths.includes(file.path) && file.kind === "untracked"
        ? { ...file, kind: "tracked", unstaged: "added" }
        : file,
    );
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
    logCommand(repoId, ["update-index", "--", ...paths], { durationMs: 8 });
    sync(repoId);
  },
  ignore_add: ({ repoId, file, pattern }: { repoId: RepoId; file: IgnoreFile; pattern: string }) =>
    addRule(repoId, ignoreSource(file), pattern),
  ignore_explain: ({ repoId, paths }: OnPaths) => paths.map((path) => explain(repoId, path)),

  app_open_editor: () => null,
  app_reveal_file: () => null,
};
