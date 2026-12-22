import type { CvsImportOptions } from "@/bindings/CvsImportOptions";
import type { DaemonOptions } from "@/bindings/DaemonOptions";
import type { InstawebServer } from "@/bindings/InstawebServer";
import type { InteropComponents } from "@/bindings/InteropComponents";
import type { P4Action } from "@/bindings/P4Action";
import type { SvnAction } from "@/bindings/SvnAction";
import {
  asOperation,
  emitMock,
  logCommand,
  type MockHandlers,
  mockError,
  pause,
  untilCancelled,
} from "@/ipc/mock";
import type { RepoId } from "@/ipc/types";
import { takeRestorePoint } from "@/sequencer/mock";

type Target = { repoId: RepoId; opId: string };

/** CVS is missing, to show what the screen says then. */
const components: InteropComponents = { svn: true, p4: true, cvsimport: false, daemon: true, instaweb: true };
const files = new Set(["/home/user/harbor-api.fast-export"]);

function exchange(tool: "svn" | "p4", publishing: string, undoNames: [string, string]) {
  return async ({
    repoId,
    action,
    confirmed,
  }: Target & { action: SvnAction | P4Action; confirmed?: boolean }): Promise<string> => {
    const isTrial = "dryRun" in action && action.dryRun;
    if (action.type === publishing && !isTrial) {
      if (!confirmed) throw mockError("confirmationRequired", "publishing cannot be undone");
      takeRestorePoint(repoId, undoNames[1]);
    }
    if (action.type === "rebase") takeRestorePoint(repoId, undoNames[0]);
    await pause(500);
    logCommand(repoId, [tool, action.type, ...(isTrial ? ["--dry-run"] : [])]);
    if (isTrial)
      return "Committing to https://svn.example.org/harbor/trunk ...\ndiff-tree 4f1c2ab~1 4f1c2ab\n";
    if (action.type === "info") return "URL: https://svn.example.org/harbor/trunk\nRevision: 412\n";
    return "Current branch main is up to date.\n";
  };
}

export const mockHandlers: MockHandlers = {
  interop_components: () => components,
  interop_fast_export: asOperation("interop_fast_export", async (args) => {
    const { repoId, file, confirmed } = args as Target & { file: string; confirmed?: boolean };
    if (files.has(file) && !confirmed) {
      throw mockError("confirmationRequired", "replacing a file cannot be undone");
    }
    await pause(600);
    files.add(file);
    logCommand(repoId, ["fast-export", "--signed-tags=abort", "--all"], { durationMs: 580 });
  }),
  interop_fast_import: asOperation("interop_fast_import", async (args) => {
    const { repoId, file, force } = args as Target & { file: string; force: boolean };
    if (!files.has(file)) throw mockError("io", "No such file or directory (os error 2)");
    takeRestorePoint(repoId, "fastImport");
    await pause(600);
    logCommand(repoId, ["fast-import", "--quiet", ...(force ? ["--force"] : [])]);
  }),
  interop_svn: exchange("svn", "dcommit", ["svnRebase", "svnDcommit"]),
  interop_p4: exchange("p4", "submit", ["p4Rebase", "p4Submit"]),
  interop_svn_clone: async (_: { url: string; path: string }) => {
    await pause(800);
    return "repo-2";
  },
  interop_p4_clone: async (_: { depot: string; path: string }) => {
    await pause(800);
    return "repo-2";
  },
  interop_cvsimport: async (_: { options: CvsImportOptions }) => {
    throw mockError("unsupported", "'git cvsimport' is not installed");
  },
  interop_daemon: async ({ options, opId }: Target & { options?: DaemonOptions }) => {
    await pause(300);
    const host = options?.listen ?? "127.0.0.1";
    emitMock("daemon:ready", { opId, url: `git://${host}:${options?.port ?? 9418}/harbor-api/.git` });
    await untilCancelled(opId);
  },
  interop_instaweb_start: async ({
    repoId,
    server,
    port,
  }: Target & { server: InstawebServer; port: number }) => {
    await pause(300);
    logCommand(repoId, ["instaweb", "--local", "--start", `--httpd=${server}`, `--port=${port}`]);
    return `http://127.0.0.1:${port}/`;
  },
  interop_instaweb_stop: ({ repoId }: Target) => logCommand(repoId, ["instaweb", "--stop"]),
};
