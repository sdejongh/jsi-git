import { useQuery } from "@tanstack/react-query";
import type { AddRemoteOptions } from "@/bindings/AddRemoteOptions";
import type { ConfigEntry } from "@/bindings/ConfigEntry";
import type { FetchedRef } from "@/bindings/FetchedRef";
import type { FetchOptions } from "@/bindings/FetchOptions";
import type { PullOptions } from "@/bindings/PullOptions";
import type { PullResult } from "@/bindings/PullResult";
import type { PushDestination } from "@/bindings/PushDestination";
import type { PushOptions } from "@/bindings/PushOptions";
import type { PushRef } from "@/bindings/PushRef";
import type { PushResult } from "@/bindings/PushResult";
import type { RemoteHead } from "@/bindings/RemoteHead";
import type { RemoteRefs } from "@/bindings/RemoteRefs";
import type { RemoteSource } from "@/bindings/RemoteSource";
import { call } from "./client";
import { useRepoQuery } from "./queries";
import type { Remote, RepoId } from "./types";

export const listRemotes = (repoId: RepoId) => call<Remote[]>("remote_list", { repoId });
export const addRemote = (repoId: RepoId, name: string, url: string) =>
  call<void>("remote_add", { repoId, name, url });
export const addRemoteWith = (
  repoId: RepoId,
  opId: string,
  name: string,
  url: string,
  options: AddRemoteOptions,
) => call<void>("remote_add", { repoId, name, url, options, opId });
/** The tracking branches are renamed too. */
export const renameRemote = (repoId: RepoId, from: string, to: string) =>
  call<void>("remote_rename", { repoId, from, to });
/** Undo brings the tracking branches back, not the configuration of the remote. */
export const removeRemote = (repoId: RepoId, name: string) => call<void>("remote_remove", { repoId, name });
/** `push` is empty when git pushes where it fetches from. */
export const setRemoteUrls = (repoId: RepoId, name: string, fetch: string[], push: string[]) =>
  call<void>("remote_set_urls", { repoId, name, fetch, push });
export const setRemoteRefspecs = (repoId: RepoId, name: string, fetch: string[], push: string[]) =>
  call<void>("remote_set_refspecs", { repoId, name, fetch, push });
export const setRemoteHead = (repoId: RepoId, opId: string, name: string, head: RemoteHead) =>
  call<void>("remote_set_head", { repoId, name, head, opId });
/** Deletes the tracking branches that are gone from the server, or only lists them. */
export const pruneRemote = (repoId: RepoId, opId: string, name: string, dryRun: boolean) =>
  call<string[]>("remote_prune", { repoId, name, dryRun, opId });
/** Asks the server for its branches and tags. Changes nothing, so it also tests the connection. */
export const getRemoteRefs = (repoId: RepoId, opId: string, source: RemoteSource) =>
  call<RemoteRefs>("remote_refs", { repoId, source, options: null, opId });
/** All remotes, unless the options say otherwise. Gives the refs that moved. */
export const fetchRemote = (repoId: RepoId, opId: string, options: FetchOptions = {}) =>
  call<FetchedRef[]>("remote_fetch", { repoId, options, opId });
/** Without a mode, fails with "divergentBranches" when both sides have commits and git is not configured. */
export const pullBranch = (repoId: RepoId, opId: string, options: PullOptions = {}) =>
  call<PullResult>("remote_pull", { repoId, options, opId });
/** Where `git push` would send a branch. Null when it has no destination yet. */
export const getPushDestination = (repoId: RepoId, branch: string) =>
  call<PushDestination | null>("remote_push_destination", { repoId, branch });
/**
 * A refusal by the server is a result, not an error: look at `success`. `confirmed` says that the user
 * accepted what forced or deleted refs lose on the server: they are refused without it, except in a dry run.
 */
export const pushRefs = (
  repoId: RepoId,
  opId: string,
  remote: string,
  refs: PushRef[],
  options: PushOptions = {},
  confirmed?: boolean,
) => call<PushResult>("remote_push", { repoId, remote, refs, options, confirmed, opId });

export const useRemotes = (repoId: RepoId) =>
  useRepoQuery(repoId, "config", ["remotes"], () => listRemotes(repoId));

/** Which refs a push sends when none is named. Empty with the usual behaviour. */
export const getPushRefspecs = async (repoId: RepoId, name: string) => {
  const entries = await call<ConfigEntry[]>("config_get_all", { repoId, key: `remote.${name}.push` });
  return entries.flatMap(({ value }) => value ?? []);
};

/** What a server has now, which only asking it can tell. Nothing is asked before `refetch()`. */
export function useServerRefs(repoId: RepoId, name: string) {
  return useQuery({
    queryKey: ["server", repoId, name],
    queryFn: () => getRemoteRefs(repoId, crypto.randomUUID(), { type: "name", name }),
    enabled: false,
    // Late as soon as it is read: it must not come back when the screen opens again.
    gcTime: 0,
  });
}
