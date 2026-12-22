import i18n from "i18next";
import {
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  HelpCircle,
  Minus,
  Plus,
  SquarePen,
  Trash2,
  Undo2,
} from "lucide-react";
import { type IconType, type MenuEntry, openDialog, type TreeNode } from "@/components";
import { hasCommand, runCommand, targetMenuEntries } from "@/extensions";
import { guard } from "@/extensions/actions";
import { openInEditor, revealFile } from "@/ipc/file";
import type { RepoId } from "@/ipc/types";
import { copyPaths, moveRows, openIgnore, showChanges, toTarget } from "./actions";
import { type ChangeNode, type ChangeRow, movable } from "./entries";
import { WhyIgnoredDialog } from "./WhyIgnoredDialog";

const run = (repoId: RepoId, action: () => unknown) => () => void guard(repoId, action);

/** Stage, unstage and discard for many rows at once, as the entries of a folder or of a group. */
function moveEntries(repoId: RepoId, rows: readonly ChangeRow[]): MenuEntry[] {
  const entry = (move: "stage" | "unstage" | "discard", icon: IconType): MenuEntry[] => {
    const count = movable(rows, move).length;
    if (count === 0) return [];
    return [
      {
        id: move,
        label: i18n.t(`changes:menu.${move}`, { count }),
        icon,
        danger: move === "discard",
        onSelect: run(repoId, () => moveRows(repoId, move, rows)),
      },
    ];
  };
  return [...entry("stage", Plus), ...entry("unstage", Minus), ...entry("discard", Undo2)];
}

const join = (...groups: MenuEntry[][]): MenuEntry[] =>
  groups
    .filter((group) => group.length > 0)
    .flatMap((group, i) =>
      i === 0 ? group : [{ type: "separator" as const, id: `separator-${i}` }, ...group],
    );

/** The menu of what is selected in the list. */
export function menuFor(
  repoId: RepoId,
  nodes: readonly TreeNode<ChangeNode>[],
  rows: readonly ChangeRow[],
): MenuEntry[] {
  const [first] = rows;
  if (!first) return [];
  const only = nodes.length === 1 ? nodes[0]?.data : undefined;
  if (first.area === "hidden") {
    return [
      {
        id: "show",
        label: i18n.t("changes:menu.show", { count: rows.length }),
        icon: Eye,
        onSelect: run(repoId, () => showChanges(repoId, rows)),
      },
      ...copyEntry(rows),
    ];
  }
  if (first.area === "ignored") {
    const single = rows.length === 1;
    return [
      ...(single
        ? [
            {
              id: "why",
              label: i18n.t("changes:why.title"),
              icon: HelpCircle,
              onSelect: () => void openDialog(<WhyIgnoredDialog repoId={repoId} path={first.path} />),
            },
            {
              id: "reveal",
              label: i18n.t("changes:menu.reveal"),
              icon: FolderOpen,
              onSelect: run(repoId, () => revealFile(repoId, first.path)),
            },
          ]
        : []),
      ...copyEntry(rows),
    ];
  }
  if (only?.type === "area") return moveEntries(repoId, rows);
  if (only?.type === "folder") {
    const { path, area } = only;
    return join(moveEntries(repoId, rows), [
      {
        id: "reveal",
        label: i18n.t("changes:menu.reveal"),
        icon: FolderOpen,
        onSelect: run(repoId, () => revealFile(repoId, path.slice(0, -1))),
      },
      ...(area === "untracked"
        ? [
            {
              id: "ignore",
              label: i18n.t("changes:menu.ignore"),
              icon: EyeOff,
              onSelect: () => void openIgnore(repoId, { path, area }),
            },
          ]
        : []),
      {
        id: "copy",
        label: i18n.t("changes:menu.copyPath", { count: 1 }),
        icon: Copy,
        onSelect: run(repoId, () => copyPaths([path])),
      },
    ]);
  }
  const target = toTarget(repoId, rows);
  return target ? targetMenuEntries("file", target) : [];
}

const copyEntry = (rows: readonly ChangeRow[]): MenuEntry[] => [
  {
    id: "copy",
    label: i18n.t("changes:menu.copyPath", { count: rows.length }),
    icon: Copy,
    onSelect: () => void copyPaths(rows.map((row) => row.path)),
  },
];

/** Enter or double click. */
export function activate(repoId: RepoId, row: ChangeRow): void {
  if (row.area === "conflicted") resolveConflict(repoId, row);
  else if (row.kind !== "deleted") void guard(repoId, () => openInEditor(repoId, row.path));
}

export const canResolve = () => hasCommand("conflicts.open");

/** Through the menu entry of the conflicts feature when it has one, because it also chooses the file. */
export function resolveConflict(repoId: RepoId, row: ChangeRow): void {
  const target = toTarget(repoId, [row]);
  const entry =
    target &&
    targetMenuEntries("file", target).find(
      (item) => item.type !== "separator" && item.id === "conflicts.resolve",
    );
  if (entry && "onSelect" in entry) entry.onSelect?.();
  else void runCommand("conflicts.open");
}

export const icons = { stage: Plus, unstage: Minus, discard: Undo2, edit: SquarePen, delete: Trash2 };
