import type { ChangeKind, FileStatus } from "@/ipc/types";

export type Area = "conflicted" | "staged" | "unstaged";

/** One row. A file changed in both the index and the working tree has two. */
export interface ChangeRow {
  key: string;
  area: Area;
  /** Null for an untracked file. */
  kind: ChangeKind | null;
  entry: FileStatus;
}

const areaOrder: Area[] = ["conflicted", "staged", "unstaged"];

export function toRows(files: readonly FileStatus[]): ChangeRow[] {
  const row = (area: Area, kind: ChangeKind | null, entry: FileStatus): ChangeRow => ({
    key: `${area}:${entry.path}`,
    area,
    kind,
    entry,
  });
  return files
    .flatMap((entry) => {
      if (entry.kind === "ignored") return [];
      if (entry.kind === "conflicted") return [row("conflicted", "unmerged", entry)];
      if (entry.kind === "untracked") return [row("unstaged", null, entry)];
      return [
        ...(entry.staged ? [row("staged", entry.staged, entry)] : []),
        ...(entry.unstaged ? [row("unstaged", entry.unstaged, entry)] : []),
      ];
    })
    .sort(
      (a, b) =>
        areaOrder.indexOf(a.area) - areaOrder.indexOf(b.area) || a.entry.path.localeCompare(b.entry.path),
    );
}
