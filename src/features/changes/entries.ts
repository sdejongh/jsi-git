import type { ChangeKind, StatusEntry } from "@/ipc/types";

export type Area = "conflicted" | "staged" | "unstaged";

/** One row. A file changed in both the index and the working tree has two. */
export interface ChangeRow {
  key: string;
  area: Area;
  kind: ChangeKind;
  entry: StatusEntry;
}

const areaOrder: Area[] = ["conflicted", "staged", "unstaged"];

export function toRows(entries: readonly StatusEntry[]): ChangeRow[] {
  const row = (area: Area, kind: ChangeKind, entry: StatusEntry): ChangeRow => ({
    key: `${area}:${entry.path}`,
    area,
    kind,
    entry,
  });
  return entries
    .flatMap((entry) => {
      if (entry.conflicted) return [row("conflicted", "modified", entry)];
      return [
        ...(entry.index ? [row("staged", entry.index, entry)] : []),
        ...(entry.worktree ? [row("unstaged", entry.worktree, entry)] : []),
      ];
    })
    .sort(
      (a, b) =>
        areaOrder.indexOf(a.area) - areaOrder.indexOf(b.area) || a.entry.path.localeCompare(b.entry.path),
    );
}
