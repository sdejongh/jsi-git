import { call } from "./client";
import type { RepoId } from "./types";

export const fetchRemote = (repoId: RepoId, opId: string) => call<void>("remote_fetch", { repoId, opId });
export const pullBranch = (repoId: RepoId, opId: string) => call<void>("remote_pull", { repoId, opId });
/** `setUpstream` publishes a branch that has no upstream yet. */
export const pushBranch = (repoId: RepoId, opId: string, setUpstream = false) =>
  call<void>("remote_push", { repoId, opId, setUpstream });
