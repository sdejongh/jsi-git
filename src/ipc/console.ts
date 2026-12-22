import type { ConsoleResult } from "@/bindings/ConsoleResult";
import { call } from "./client";
import type { RepoId } from "./types";

/**
 * Runs any git command, given without `git`. The output comes with `console:output`. A command that may
 * lose something Undo cannot bring back fails with `confirmationRequired` until `confirmed`.
 */
export const runConsole = (repoId: RepoId, opId: string, args: string[], confirmed: boolean) =>
  call<ConsoleResult>("console_run", { repoId, opId, args, confirmed });
