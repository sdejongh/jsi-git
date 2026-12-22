import type { ResetMode } from "@/bindings/ResetMode";
import type { FileStatus } from "@/ipc/types";

export const modes = ["mixed", "soft", "hard", "keep", "merge"] as const satisfies readonly ResetMode[];

/** What becomes of each of the three places. */
export type Effect =
  /** Not touched. */
  | "kept"
  /** Becomes what the chosen commit has. */
  | "replaced"
  /** As the chosen commit, except for the local changes. Refused when both concern the same file. */
  | "merged";

export const effects: Record<ResetMode, { staged: Effect; files: Effect }> = {
  soft: { staged: "kept", files: "kept" },
  mixed: { staged: "replaced", files: "kept" },
  hard: { staged: "replaced", files: "replaced" },
  keep: { staged: "replaced", files: "merged" },
  merge: { staged: "replaced", files: "merged" },
};

/** Uncommitted changes this mode throws away. Untracked files always stay. */
export function lostChanges(mode: ResetMode, files: readonly FileStatus[]): string[] {
  const own = files.filter(({ kind }) => kind === "tracked" || kind === "conflicted");
  if (mode === "hard") return own.map(({ path }) => path);
  // `merge` keeps what is not staged, and gives up when a file has both.
  if (mode === "merge") return own.filter(({ unstaged }) => unstaged === null).map(({ path }) => path);
  return [];
}

/** Files that make git refuse: changed here, and different in the chosen commit. */
export function blockingFiles(
  mode: ResetMode,
  files: readonly FileStatus[],
  different: readonly string[],
): string[] {
  const others = new Set(different);
  const own = files.filter(({ kind }) => kind === "tracked");
  if (mode === "keep") return own.map(({ path }) => path).filter((path) => others.has(path));
  if (mode === "merge")
    return own
      .filter(({ path, staged, unstaged }) => unstaged !== null && (staged !== null || others.has(path)))
      .map(({ path }) => path);
  return [];
}
