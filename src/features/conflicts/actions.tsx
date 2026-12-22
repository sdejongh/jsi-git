import i18n from "i18next";
import type { ConflictSide } from "@/bindings/ConflictSide";
import type { RepoPath } from "@/bindings/RepoPath";
import { formatCommand, openDialog, toast } from "@/components";
import { runOperation } from "@/extensions";
import {
  forgetResolutions,
  isErrorKind,
  markResolved,
  resolveWithSide,
  restoreConflict,
  runMergeTool,
  setRerereEnabled,
} from "@/ipc/conflict";
import type { RepoId, Scope } from "@/ipc/types";
import { useWorkspace } from "@/stores/workspace";
import { MarkersDialog } from "./MarkersDialog";
import { displayPath, fileName } from "./model/paths";
import { publishDraft, useRunningTool } from "./store";

export const viewId = "conflicts";
export const refresh: Scope[] = ["status", "operation"];

const text = (key: string, values?: Record<string, unknown>) => i18n.t(`conflicts:${key}`, values ?? {});

/** Shows a file in the view, or lets the view pick the next one to resolve. */
export function selectFile(repoId: RepoId, path: RepoPath | null): void {
  useWorkspace.getState().setSelection(repoId, viewId, path === null ? [] : [path]);
}

/** Forgets the unsaved choices of files that were settled another way. */
async function dropSessions(repoId: RepoId, paths: readonly RepoPath[]) {
  const { closeSession } = await import("./editor/session");
  for (const path of paths) {
    closeSession(repoId, path);
    publishDraft(repoId, path, null);
  }
}

/** Says what was done: one file by its name, or how many. */
const resolvedText = (paths: readonly RepoPath[]) =>
  text("done.resolved", { count: paths.length, name: fileName(paths[0] ?? "") });

/** Settles files with one version. `name` is that of the side, for the title. */
export async function takeSide(
  repoId: RepoId,
  paths: RepoPath[],
  side: ConflictSide,
  name: string,
): Promise<void> {
  const done = await runOperation({
    repoId,
    title: text("run.takeSide", { name }),
    run: async (opId) => {
      await resolveWithSide(repoId, paths, side, opId);
      await dropSessions(repoId, paths);
      return true;
    },
    success: resolvedText(paths),
    undoable: true,
    refresh,
  });
  if (done) selectFile(repoId, null);
}

/** Accepts files as they are on disk. If conflict markers are left, asks first. */
export async function acceptAsIs(repoId: RepoId, paths: RepoPath[], allowMarkers = false): Promise<void> {
  const result = await runOperation({
    repoId,
    title: text("run.accept"),
    command: formatCommand("add", "--", ...paths.map(displayPath)),
    run: async (opId) => {
      try {
        await markResolved(repoId, paths, allowMarkers, opId);
        await dropSessions(repoId, paths);
        return "done" as const;
      } catch (error) {
        if (isErrorKind(error, "unmergedFiles")) return "markers" as const;
        throw error;
      }
    },
    refresh,
  });
  if (result === "markers") {
    if (await openDialog<boolean>(<MarkersDialog name={fileName(paths[0] ?? "")} lines={[]} />)) {
      await acceptAsIs(repoId, paths, true);
    }
  } else if (result === "done") {
    toast({ tone: "success", title: resolvedText(paths) });
    selectFile(repoId, null);
  }
}

/** Puts files back as the operation left them, with all their conflicts. */
export async function restore(repoId: RepoId, paths: RepoPath[]): Promise<void> {
  const done = await runOperation({
    repoId,
    title: text("run.restore"),
    run: async (opId) => {
      await restoreConflict(repoId, paths, null, opId);
      await dropSessions(repoId, paths);
      return true;
    },
    success: text("done.restored", { count: paths.length, name: fileName(paths[0] ?? "") }),
    undoable: true,
    refresh,
  });
  if (done && paths.length === 1) selectFile(repoId, paths[0] ?? null);
}

/** Opens a file in another program and waits until it is closed. */
export async function openInTool(repoId: RepoId, path: RepoPath, tool: string | null): Promise<void> {
  const { start, stop } = useRunningTool.getState();
  const result = await runOperation({
    repoId,
    title: tool ? text("run.tool", { tool }) : text("run.defaultTool"),
    command: formatCommand("mergetool", "--no-prompt", tool && `--tool=${tool}`, "--", displayPath(path)),
    run: async (opId) => {
      start({ repoId, path, tool, opId });
      try {
        return await runMergeTool(repoId, path, tool, opId);
      } finally {
        stop(opId);
      }
    },
    refresh,
  });
  if (result === true) {
    await dropSessions(repoId, [path]);
    toast({ tone: "success", title: resolvedText([path]) });
    selectFile(repoId, null);
  } else if (result === false) {
    toast({ title: text("done.toolClosed", { name: fileName(path) }) });
  }
}

/** Forgets how these conflicts were resolved before. With `again`, also shows them again as they were. */
export async function forgetRemembered(repoId: RepoId, paths: RepoPath[], again = false): Promise<void> {
  await runOperation({
    repoId,
    title: text("run.forget"),
    command: formatCommand("rerere", "forget", "--", ...paths.map(displayPath)),
    run: async (opId) => {
      await forgetResolutions(repoId, paths);
      if (!again) return;
      await restoreConflict(repoId, paths, null, opId);
      await dropSessions(repoId, paths);
    },
    success: text("done.forgotten", { count: paths.length }),
    refresh,
  });
}

export function changeRerere(repoId: RepoId, enabled: boolean, autoUpdate: boolean): Promise<unknown> {
  return runOperation({
    repoId,
    title: text("run.rerere"),
    command: formatCommand("config", "--local", "rerere.enabled", String(enabled)),
    run: () => setRerereEnabled(repoId, enabled, autoUpdate),
    refresh: ["status", "config"],
  });
}
