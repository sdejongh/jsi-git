import i18n from "i18next";
import type { ChangeKind } from "@/bindings/ChangeKind";
import type { FileStatus } from "@/bindings/FileStatus";
import type { Status } from "@/bindings/Status";
import { displayPath, formatCommand, openDialog, toast } from "@/components";
import { runOperation, type Targets } from "@/extensions";
import { removeFiles, setIndexFlags, intentToAdd as writeIntentToAdd } from "@/ipc/file";
import { queryClient, repoKey } from "@/ipc/queries";
import { discardPaths, stageAll, stagePaths, unstageAll, unstagePaths, whileMoving } from "@/ipc/stage";
import { getStatus } from "@/ipc/status";
import type { RepoId } from "@/ipc/types";
import { useWorkspace } from "@/stores/workspace";
import {
  type ChangeRow,
  discardKind,
  movable,
  nextKey,
  pathsOf,
  type RowKind,
  rowKey,
  toRows,
} from "./entries";
import { IgnoreDialog } from "./IgnoreDialog";
import { RenameDialog } from "./RenameDialog";
import { viewId } from "./store";

/** The files in the order of the screen, to know which one comes next. Kept by the list. */
export const shownRows = new Map<RepoId, readonly ChangeRow[]>();

const selectionOf = (repoId: RepoId) => useWorkspace.getState().selections[`${repoId}/${viewId}`] ?? [];

export function selectFile(repoId: RepoId, key: string | null): void {
  useWorkspace.getState().setSelection(repoId, viewId, key === null ? [] : [key]);
}

/** Selects the file after those that leave the group, if they are what is selected. */
export function leaveRows(repoId: RepoId, rows: readonly ChangeRow[]): void {
  const leaving = new Set(rows.map((row) => row.key));
  const selected = selectionOf(repoId);
  const shown = shownRows.get(repoId) ?? [];
  const isLeaving = (key: string) =>
    leaving.has(key) || !shown.some((row) => row.key === key || row.area === key);
  if (selected.length > 0 && selected.every(isLeaving)) selectFile(repoId, nextKey(shown, leaving));
}

/** "config.rs", or "12 files". */
const nameRows = (rows: readonly ChangeRow[]) =>
  rows.length === 1
    ? displayPath(rows[0]?.path ?? "")
        .split("/")
        .filter(Boolean)
        .at(-1)
    : i18n.t("changes:files", { count: rows.length });

/** Whether these rows are all that can be moved: git is then much faster without a list of paths. */
function isEverything(repoId: RepoId, rows: readonly ChangeRow[], isStaged: boolean): boolean {
  const files = queryClient.getQueryData<Status>(repoKey(repoId, "status", "entries"))?.files ?? [];
  // Staging everything would also mark conflicts as resolved, and unstaging everything forget them.
  if (files.some((file) => file.kind === "conflicted")) return false;
  const isConcerned = (file: FileStatus) =>
    isStaged ? file.staged !== null : file.unstaged !== null || file.kind === "untracked";
  return files.filter(isConcerned).length === rows.length;
}

const shortPaths = (paths: readonly string[]) => (paths.length > 3 ? ["…"] : paths);

/** Stages, unstages or discards files, then moves on to the next one. Discarding can be undone. */
export async function moveRows(
  repoId: RepoId,
  move: "stage" | "unstage" | "discard",
  selected: readonly ChangeRow[],
): Promise<void> {
  const rows = movable(selected, move);
  const [first] = rows;
  if (!first) return;
  const paths = pathsOf(rows);
  const name = nameRows(rows);
  leaveRows(repoId, rows);
  if (move === "discard") {
    const isStaged = first.area === "staged";
    const isNew = rows.every((row) => row.area === "untracked");
    await runOperation({
      repoId,
      title: i18n.t(isNew ? "changes:run.deleting" : "changes:run.discarding", { name }),
      command: isNew
        ? formatCommand("clean", "--force", "--", ...shortPaths(paths))
        : formatCommand(
            "restore",
            isStaged && "--staged",
            isStaged && "--worktree",
            "--",
            ...shortPaths(paths),
          ),
      run: (opId) =>
        whileMoving(repoId, discardKind(first.area), paths, () =>
          discardPaths(repoId, paths, isStaged, opId),
        ),
      success: i18n.t(isNew ? "changes:run.deleted" : "changes:run.discarded", { name }),
      undoable: true,
    });
    return;
  }
  const isAll = isEverything(repoId, rows, move === "unstage");
  const [all, some] = move === "stage" ? [stageAll, stagePaths] : [unstageAll, unstagePaths];
  await runOperation({
    repoId,
    title: i18n.t(move === "stage" ? "changes:run.staging" : "changes:run.unstaging", { name }),
    command:
      move === "stage"
        ? formatCommand("add", "--all", ...(isAll ? [] : ["--", ...shortPaths(paths)]))
        : formatCommand("reset", ...(isAll ? [] : ["--", ...shortPaths(paths)])),
    run: (opId) =>
      whileMoving(repoId, move, paths, () => (isAll ? all(repoId, opId) : some(repoId, paths, opId))),
    // whileMoving() refreshes the status. The history does not change.
    refresh: [],
  });
}

export function removeTracked(repoId: RepoId, rows: readonly ChangeRow[], keepFiles: boolean) {
  const paths = rows.map((row) => row.path);
  const name = nameRows(rows);
  leaveRows(repoId, rows);
  return runOperation({
    repoId,
    title: i18n.t(keepFiles ? "changes:run.untracking" : "changes:run.deleting", { name }),
    command: formatCommand("rm", keepFiles && "--cached", "--", ...shortPaths(paths)),
    run: () => removeFiles(repoId, paths, { keepFiles, recursive: true, force: true }),
    success: i18n.t(keepFiles ? "changes:run.untracked" : "changes:run.deleted", { name }),
    undoable: true,
  });
}

export function intentToAdd(repoId: RepoId, rows: readonly ChangeRow[]) {
  const paths = rows.map((row) => row.path);
  const [first] = rows;
  if (rows.length === 1 && first) selectFile(repoId, rowKey("unstaged", first.path));
  return runOperation({
    repoId,
    title: i18n.t("changes:run.announcing", { name: nameRows(rows) }),
    command: formatCommand("add", "--intent-to-add", "--", ...shortPaths(paths)),
    run: () => writeIntentToAdd(repoId, paths),
    refresh: ["status"],
  });
}

/** Stops showing the changes of tracked files, in the way made to keep them (`--skip-worktree`). */
export function hideChanges(repoId: RepoId, rows: readonly ChangeRow[]) {
  const paths = rows.map((row) => row.path);
  leaveRows(repoId, rows);
  return runOperation({
    repoId,
    title: i18n.t("changes:run.hiding", { name: nameRows(rows) }),
    command: formatCommand("update-index", "--skip-worktree", "--", ...shortPaths(paths)),
    run: () => setIndexFlags(repoId, paths, { skipWorktree: true }),
    success: i18n.t("changes:run.hidden", { name: nameRows(rows) }),
    refresh: ["status"],
  });
}

export function showChanges(repoId: RepoId, rows: readonly ChangeRow[]) {
  const paths = rows.map((row) => row.path);
  return runOperation({
    repoId,
    title: i18n.t("changes:run.showing", { name: nameRows(rows) }),
    command: formatCommand(
      "update-index",
      "--no-assume-unchanged",
      "--no-skip-worktree",
      "--",
      ...shortPaths(paths),
    ),
    run: () => setIndexFlags(repoId, paths, { assumeUnchanged: false, skipWorktree: false }),
    refresh: ["status"],
  });
}

export async function copyPaths(paths: readonly string[]): Promise<void> {
  await navigator.clipboard.writeText(paths.join("\n"));
  toast({ title: i18n.t("components:copied"), tone: "success", duration: 2000 });
}

export const openRename = (repoId: RepoId, row: ChangeRow) =>
  openDialog(<RenameDialog repoId={repoId} path={row.path} />);
export const openIgnore = (repoId: RepoId, row: Pick<ChangeRow, "path" | "area">) =>
  openDialog(<IgnoreDialog repoId={repoId} path={row.path} isTracked={row.area !== "untracked"} />);

/* ------------------------------------------------------------------ targets */

type FileTargets = Targets["file"];

/** What other features see of the rows. Null when they are not in the status of git. */
export function toTarget(repoId: RepoId, rows: readonly ChangeRow[]): FileTargets | null {
  const [first] = rows;
  if (!first || first.area === "hidden" || first.area === "ignored") return null;
  return {
    repoId,
    area: first.area === "untracked" ? "unstaged" : first.area,
    files: rows
      .filter((row) => row.area !== "hidden" && row.area !== "ignored")
      .map((row) => ({
        path: row.path,
        originalPath: row.originalPath,
        kind:
          row.kind === "conflicted" ? "unmerged" : row.kind === "untracked" ? null : (row.kind as ChangeKind),
      })),
  };
}

export function fromTarget({ repoId, area, files }: FileTargets): ChangeRow[] {
  if (area === "revision") return [];
  const shown = new Map(shownRows.get(repoId)?.map((row) => [row.key, row]));
  return files.map(({ path, originalPath, kind }) => {
    const own = area === "unstaged" && kind === null ? "untracked" : area;
    return (
      shown.get(rowKey(own, path)) ?? {
        key: rowKey(own, path),
        area: own,
        path,
        originalPath,
        kind: own === "conflicted" ? "conflicted" : ((kind ?? "modified") as RowKind),
        isPartial: false,
        submodule: null,
        flags: null,
      }
    );
  });
}

export const selectedRows = (repoId: RepoId): ChangeRow[] => {
  const keys = new Set(selectionOf(repoId));
  return (shownRows.get(repoId) ?? []).filter((row) => keys.has(row.key) || keys.has(row.area));
};

/** Back to the last commit: staged, not staged and new files. Conflicts stay. */
export async function discardAll(repoId: RepoId): Promise<void> {
  const { files } = await queryClient.fetchQuery({
    queryKey: repoKey(repoId, "status", "entries"),
    queryFn: () => getStatus(repoId),
  });
  const rows = toRows(files).filter((row) => row.area !== "conflicted");
  const paths = pathsOf(rows);
  if (paths.length === 0) return;
  const name = i18n.t("changes:files", { count: new Set(rows.map((row) => row.path)).size });
  await runOperation({
    repoId,
    title: i18n.t("changes:run.discarding", { name }),
    command: formatCommand("restore", "--staged", "--worktree", "--", "…"),
    run: (opId) => whileMoving(repoId, "discardStaged", paths, () => discardPaths(repoId, paths, true, opId)),
    success: i18n.t("changes:run.discarded", { name }),
    undoable: true,
  });
}
