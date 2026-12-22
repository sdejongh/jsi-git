import type { BisectRunResult } from "@/bindings/BisectRunResult";
import type { BisectStartOptions } from "@/bindings/BisectStartOptions";
import type { BisectState } from "@/bindings/BisectState";
import type { BisectVerdict } from "@/bindings/BisectVerdict";
import type { ConsoleOutput } from "@/bindings/ConsoleOutput";
import type { OperationResult } from "@/bindings/OperationResult";
import { call } from "./client";
import { subscribe } from "./events";
import { useRepoQuery } from "./queries";
import type { RepoId } from "./types";

declare module "@/ipc/events" {
  interface BackendEvents {
    "console:output": ConsoleOutput;
  }
}

export const getBisectState = (repoId: RepoId) => call<BisectState | null>("bisect_state", { repoId });
export const getBisectCandidates = (repoId: RepoId) => call<string[]>("bisect_candidates", { repoId });
export const startBisect = (repoId: RepoId, options: BisectStartOptions, opId: string) =>
  call<BisectState>("bisect_start", { repoId, options, opId });
/** Without revisions, the verdict is on the commit being tested. */
export const markBisect = (repoId: RepoId, verdict: BisectVerdict, revisions: string[], opId: string) =>
  call<BisectState>("bisect_mark", { repoId, verdict, revisions, opId });
export const resetBisect = (repoId: RepoId, opId: string) =>
  call<void>("bisect_reset", { repoId, revision: null, opId });
export const getBisectLog = (repoId: RepoId) => call<string>("bisect_log", { repoId });
export const replayBisect = (repoId: RepoId, log: string, opId: string) =>
  call<BisectState>("bisect_replay", { repoId, log, opId });
/** Runs what the user typed in a shell, on old versions of the code. Lines come with `console:output`. */
export const runBisect = (repoId: RepoId, command: string, opId: string) =>
  call<BisectRunResult>("bisect_run", { repoId, command, opId });
/** The text printed by the command of one operation, as it comes. */
export const watchOutput = (opId: string, onText: (text: string) => void) =>
  subscribe("console:output", (output) => {
    if (output.opId === opId) onText(output.text);
  });

/* What to do with the commit that was found. */
export const createBranchAt = (repoId: RepoId, name: string, start: string) =>
  call<void>("branch_create", { repoId, name, options: { start } });
export const revertCommit = (repoId: RepoId, revision: string, opId: string) =>
  call<OperationResult>("pick_revert", {
    repoId,
    source: { type: "commits", revisions: [revision] },
    options: {},
    opId,
  });

export const useBisectState = (repoId: RepoId) =>
  useRepoQuery(repoId, "operation", ["bisect"], () => getBisectState(repoId));
