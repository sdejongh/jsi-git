/**
 * How views send the user to one another without knowing each other: the name of the view and the
 * parameters it accepts. The view that receives them applies them once, with useIncomingParams().
 */
import { useEffect, useRef } from "react";
import type { RepoId } from "@/ipc/types";
import { useWorkspace, type ViewParams } from "@/stores/workspace";
import { navigate } from "./actions";

/** A file, a folder or just a revision in the file views. `revision: null` is the working tree. */
export type FileLink = {
  path?: string;
  revision?: string | null;
  /** From 1. */
  line?: number;
  folder?: boolean;
};

export type HistorySearch = {
  /** Searched in commit messages. */
  text?: string;
  /** `git log -S` (occurrences) or `-G` (changedLines). */
  content?: string;
  contentMode?: "occurrences" | "changedLines";
  path?: string;
};

export const openFile = (repoId: RepoId, link: FileLink) => navigate("files", link, repoId);
export const openBlame = (repoId: RepoId, link: FileLink & { path: string }) =>
  navigate("blame", link, repoId);
export const openSearch = (repoId: RepoId, revision: string | null) =>
  navigate("search", { revision }, repoId);
export const showInHistory = (repoId: RepoId, oid: string) => navigate("history", { commit: oid }, repoId);
export const searchHistory = (repoId: RepoId, search: HistorySearch) =>
  navigate("history", { search }, repoId);

/** Applies what navigate() gave to a view, then forgets it: coming back later keeps what was done since. */
export function useIncomingParams(
  repoId: RepoId,
  viewId: string,
  params: ViewParams,
  apply: (params: ViewParams) => void,
): void {
  const latest = useRef(apply);
  latest.current = apply;
  useEffect(() => {
    if (Object.keys(params).length === 0) return;
    latest.current(params);
    useWorkspace.getState().setView(repoId, viewId, {});
  }, [repoId, viewId, params]);
}
