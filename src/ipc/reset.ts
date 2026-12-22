import type { ResetMode } from "@/bindings/ResetMode";
import { call } from "./client";
import type { RepoId } from "./types";

/** Moves the current branch to a revision. A restore point is taken first. */
export const resetTo = (repoId: RepoId, mode: ResetMode, target: string, opId: string) =>
  call<void>("reset_run", { repoId, mode, target, opId });
