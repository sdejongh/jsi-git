import { create } from "zustand";
import type { RepoId } from "@/ipc/types";

/** The objects looked at one after the other, to go back as in a browser. */
interface Trail {
  visited: string[];
  at: number;
}
const start: Trail = { visited: ["HEAD"], at: 0 };
const useTrails = create<Record<RepoId, Trail>>(() => ({}));

const change = (repoId: RepoId, next: (trail: Trail) => Trail) =>
  useTrails.setState((state) => ({ [repoId]: next(state[repoId] ?? start) }));

/** Follows a link, or what was typed. */
export const visit = (repoId: RepoId, revision: string) =>
  change(repoId, (trail) => {
    const { visited, at } = trail;
    if (visited[at] === revision) return trail;
    return { visited: [...visited.slice(0, at + 1), revision].slice(-100), at: Math.min(at + 1, 99) };
  });

export const step = (repoId: RepoId, by: -1 | 1) =>
  change(repoId, ({ visited, at }) => ({
    visited,
    at: Math.min(visited.length - 1, Math.max(0, at + by)),
  }));

export function useTrail(repoId: RepoId) {
  const { visited, at } = useTrails((state) => state[repoId]) ?? start;
  return {
    revision: visited[at] ?? "HEAD",
    canGoBack: at > 0,
    canGoForward: at < visited.length - 1,
  };
}
