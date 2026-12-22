import i18n from "i18next";
import { resolveViewId } from "@/app/nav/views";
import { retireUndo, toast } from "@/components/Toast";
import { describeError, type GitError, normalizeError } from "@/ipc/errors";
import { redoLast, undoLast } from "@/ipc/operation";
import { appKey, invalidateRepo, queryClient } from "@/ipc/queries";
import type { RepoId, Registry as RepoRegistry, RepoSummary, Scope } from "@/ipc/types";
import { useOperations } from "@/stores/operations";
import { useSettings } from "@/stores/settings";
import { useUi } from "@/stores/ui";
import { useWorkspace, type ViewParams } from "@/stores/workspace";
import { getRegistry } from "./registry";
import type { AppContext, CommandContribution, RepoContext } from "./types";

/* These functions work anywhere, in React or not. They act on the active tab unless told otherwise. */

function findRepo(repoId: RepoId | null): RepoSummary | null {
  const registry = queryClient.getQueryData<RepoRegistry>(appKey("registry"));
  return registry?.repos.find((repo) => repo.id === repoId) ?? null;
}

export function getAppContext(): AppContext {
  const { activeTab, repos } = useWorkspace.getState();
  const { mode } = useSettings.getState();
  const repo = findRepo(activeTab);
  return { repo, mode, viewId: repo ? resolveViewId(repos[repo.id]?.viewId ?? null, mode) : null };
}

/** Shows a view of a repository, opening its tab if needed. */
export function navigate(
  viewId: string,
  params: ViewParams = {},
  repoId = useWorkspace.getState().activeTab,
): void {
  if (repoId === null) return;
  const workspace = useWorkspace.getState();
  workspace.openTab(repoId);
  workspace.setView(repoId, viewId, params);
}

function isAvailable(command: CommandContribution, ctx: AppContext): boolean {
  if (command.scope === "app") return command.when?.(ctx) ?? true;
  return ctx.repo !== null && (command.when?.(ctx as RepoContext) ?? true);
}

/** Commands that can run now, for the palette and the toolbar. */
export function availableCommands(ctx = getAppContext()): CommandContribution[] {
  return getRegistry().commands.filter((command) => isAvailable(command, ctx));
}

export async function executeCommand(command: CommandContribution, ctx = getAppContext()): Promise<void> {
  if (!isAvailable(command, ctx)) return;
  await guard(ctx.repo?.id ?? null, () =>
    command.scope === "repo" ? command.run(ctx as RepoContext) : command.run(ctx),
  );
}

/**
 * Runs another feature's command by id. Does nothing when that feature is absent. After waiting for
 * something, give the repository: the user may have gone to another tab in the meantime.
 */
export async function runCommand(id: string, repoId?: RepoId): Promise<void> {
  const command = getRegistry().commands.find((item) => item.id === id);
  const ctx = getAppContext();
  if (command) await executeCommand(command, repoId ? { ...ctx, repo: findRepo(repoId) } : ctx);
}

export function hasCommand(id: string): boolean {
  return getRegistry().commands.some((command) => command.id === id);
}

/** Runs a contribution and reports an unexpected failure instead of losing it. */
export async function guard(repoId: RepoId | null, run: () => unknown): Promise<void> {
  try {
    await run();
  } catch (error) {
    reportError(error, repoId);
  }
}

/** Shows an error in plain language, with the fix a feature offers for it, or else its details. */
export function reportError(cause: unknown, repoId: RepoId | null = null): void {
  const error = normalizeError(cause);
  if (error.kind === "Cancelled") return;
  const { title, help } = describeError(error);
  const repo = findRepo(repoId);
  const ctx = repo ? ({ ...getAppContext(), repo } satisfies RepoContext) : null;
  const fix = ctx
    ? getRegistry().errorFixes.find((item) => item.kind === error.kind && (item.when?.(error, ctx) ?? true))
    : undefined;
  toast({
    tone: "danger",
    title,
    description: error.kind === "Unknown" ? error.detail : help,
    action:
      fix && ctx
        ? { label: i18n.t(fix.title), onSelect: () => void guard(repoId, () => fix.run(error, ctx)) }
        : {
            label: i18n.t("components:showDetails"),
            onSelect: () => useUi.getState().set({ activityOpen: true }),
          },
  });
}

export interface RunOptions<T> {
  repoId: RepoId | null;
  /** Translated, in the present: "Pushing main". */
  title: string;
  /** The git command, for the activity panel. Build it with formatCommand(). */
  command?: string;
  /** Does the work. Give `opId` to the backend so that progress and cancelling work. */
  run: (opId: string) => Promise<T>;
  /** Translated message once done. Without it, success is silent. */
  success?: string | ((result: T) => string);
  /** The backend took a restore point: the success message offers Undo. */
  undoable?: boolean;
  /** For an error explained next to the control that caused it. Return true to not report it again. */
  onError?: (error: GitError) => boolean;
  /** Scopes to refresh at once, without waiting for the watcher. */
  refresh?: Scope[];
}

/**
 * The way to run anything that changes a repository. It tracks progress in the activity panel, reports
 * success with Undo, and explains errors. Resolves with undefined when it failed or was cancelled.
 */
export async function runOperation<T>(options: RunOptions<T>): Promise<T | undefined> {
  const { repoId, title, command, run, success, undoable, onError, refresh = ["status", "refs"] } = options;
  const opId = crypto.randomUUID();
  const { start, finish } = useOperations.getState();
  start({ opId, repoId, title, command: command ?? null });
  try {
    const result = await run(opId);
    finish(opId, "done");
    if (repoId) invalidateRepo(repoId, refresh);
    if (success !== undefined) {
      toast({
        tone: "success",
        title: typeof success === "function" ? success(result) : success,
        onUndo: undoable && repoId ? () => void undoOperation(repoId) : undefined,
      });
    }
    return result;
  } catch (cause) {
    const error: GitError = normalizeError(cause);
    finish(opId, error.kind === "Cancelled" ? "cancelled" : "failed", error);
    if (repoId) invalidateRepo(repoId, refresh);
    if (!onError?.(error)) reportError(error, repoId);
    return undefined;
  }
}

const everything: Scope[] = ["status", "refs", "stash", "operation"];

export function undoOperation(repoId: RepoId): Promise<void> {
  retireUndo();
  return runOperation({
    repoId,
    title: i18n.t("shell:undo.running"),
    run: () => undoLast(repoId),
    success: i18n.t("shell:undo.done"),
    refresh: everything,
  });
}

export function redoOperation(repoId: RepoId): Promise<void> {
  retireUndo();
  return runOperation({
    repoId,
    title: i18n.t("shell:undo.redoing"),
    run: () => redoLast(repoId),
    success: i18n.t("shell:undo.redone"),
    refresh: everything,
  });
}
