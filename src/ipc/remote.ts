import type { FetchedRef } from "@/bindings/FetchedRef";
import type { FetchOptions } from "@/bindings/FetchOptions";
import type { PullOptions } from "@/bindings/PullOptions";
import type { PullResult } from "@/bindings/PullResult";
import type { PushDestination } from "@/bindings/PushDestination";
import type { PushOptions } from "@/bindings/PushOptions";
import type { PushRef } from "@/bindings/PushRef";
import type { PushResult } from "@/bindings/PushResult";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { Remote, RepoId } from "./types";

export const listRemotes = (repoId: RepoId) => call<Remote[]>("remote_list", { repoId });
export const addRemote = (repoId: RepoId, name: string, url: string) =>
  call<void>("remote_add", { repoId, name, url });
/** All remotes, unless the options say otherwise. Gives the refs that moved. */
export const fetchRemote = (repoId: RepoId, opId: string, options: FetchOptions = {}) =>
  call<FetchedRef[]>("remote_fetch", { repoId, options, opId });
/** Without a mode, fails with "divergentBranches" when both sides have commits and git is not configured. */
export const pullBranch = (repoId: RepoId, opId: string, options: PullOptions = {}) =>
  call<PullResult>("remote_pull", { repoId, options, opId });
/** Where `git push` would send a branch. Null when it has no destination yet. */
export const getPushDestination = (repoId: RepoId, branch: string) =>
  call<PushDestination | null>("remote_push_destination", { repoId, branch });
/** A refusal by the server is a result, not an error: look at `success`. */
export const pushRefs = (
  repoId: RepoId,
  opId: string,
  remote: string,
  refs: PushRef[],
  options: PushOptions = {},
) => call<PushResult>("remote_push", { repoId, remote, refs, options, opId });

export const useRemotes = (repoId: RepoId) =>
  useRepoQuery(repoId, "config", ["remotes"], () => listRemotes(repoId));
