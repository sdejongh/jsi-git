import type { CherryPickOptions } from "@/bindings/CherryPickOptions";
import type { OperationResult } from "@/bindings/OperationResult";
import type { PickSource } from "@/bindings/PickSource";
import type { RevertOptions } from "@/bindings/RevertOptions";
import { call } from "./client";
import type { RepoId } from "./types";

/* Continuing, skipping and aborting are in ./conflict. */

/** Applies commits on top of HEAD, in the order given. One that stops is a result, not an error. */
export const cherryPick = (repoId: RepoId, source: PickSource, options: CherryPickOptions, opId: string) =>
  call<OperationResult>("pick_run", { repoId, source, options, opId });
/** Makes commits that undo others, in the order given. */
export const revertCommits = (repoId: RepoId, source: PickSource, options: RevertOptions, opId: string) =>
  call<OperationResult>("pick_revert", { repoId, source, options, opId });
