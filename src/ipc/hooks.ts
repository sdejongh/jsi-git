import { useQuery } from "@tanstack/react-query";
import type { HookRun } from "@/bindings/HookRun";
import type { Hooks } from "@/bindings/Hooks";
import type { RunHookOptions } from "@/bindings/RunHookOptions";
import { call } from "./client";
import { repoKey } from "./queries";
import type { RepoId } from "./types";

export const listHooks = (repoId: RepoId) => call<Hooks>("hooks_list", { repoId });
/** The content of a hook, or of its sample when there is no hook. */
export const readHook = (repoId: RepoId, name: string) => call<string>("hooks_read", { repoId, name });
/** Nothing brings the previous content back: ask first, or keep it. */
export const writeHook = (
  repoId: RepoId,
  name: string,
  content: string,
  enable: boolean,
  confirmed: boolean,
) => call<void>("hooks_write", { repoId, name, content, enable, confirmed });
/** From then on git runs it. */
export const enableHook = (repoId: RepoId, name: string) => call<void>("hooks_enable", { repoId, name });
export const disableHook = (repoId: RepoId, name: string) => call<void>("hooks_disable", { repoId, name });
/** The hook is enabled at once. */
export const createHookFromSample = (repoId: RepoId, name: string) =>
  call<void>("hooks_create_from_sample", { repoId, name });
export const deleteHook = (repoId: RepoId, name: string, confirmed: boolean) =>
  call<void>("hooks_delete", { repoId, name, confirmed });
/** Runs a program of the repository: only when the user asks. What it prints comes with `console:output`. */
export const runHook = (repoId: RepoId, name: string, options: RunHookOptions, opId: string) =>
  call<HookRun>("hooks_run", { repoId, name, options, opId });

/** Read again each time they are shown: another program can change the files. */
export const useHooks = (repoId: RepoId) =>
  useQuery({
    queryKey: repoKey(repoId, "config", "hooks"),
    queryFn: () => listHooks(repoId),
    staleTime: 0,
  });
export const useHookContent = (repoId: RepoId, name: string, enabled: boolean) =>
  useQuery({
    queryKey: repoKey(repoId, "config", "hook", name),
    queryFn: () => readHook(repoId, name),
    staleTime: 0,
    enabled,
  });
