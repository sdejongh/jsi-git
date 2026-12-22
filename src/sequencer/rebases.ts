import { create } from "zustand";
import type { RepoId } from "@/ipc/types";

/** What is needed to compare a branch before and after a rebase. */
export interface RebaseRecord {
  branch: string | null;
  /** The tip before. */
  before: string;
  /** The commits rebased are those of `before` that this one does not have. Null when it was all of them. */
  from: string | null;
  /** What they were applied on. */
  onto: string | null;
  /** The tip after, once the rebase is over. */
  after: string | null;
}

interface RebaseHistory {
  last: Record<RepoId, RebaseRecord | undefined>;
  begin: (repoId: RepoId, record: Omit<RebaseRecord, "after">) => void;
  finish: (repoId: RepoId, after: string) => void;
  forget: (repoId: RepoId) => void;
}

/** The last rebase of each repository, for this session. A rebase can stop, so its end comes later. */
export const useRebaseHistory = create<RebaseHistory>()((set) => ({
  last: {},
  begin: (repoId, record) => set(({ last }) => ({ last: { ...last, [repoId]: { ...record, after: null } } })),
  finish: (repoId, after) =>
    set(({ last }) => {
      const record = last[repoId];
      return record ? { last: { ...last, [repoId]: { ...record, after } } } : { last };
    }),
  forget: (repoId) => set(({ last }) => ({ last: { ...last, [repoId]: undefined } })),
}));

export type FinishedRebase = RebaseRecord & { from: string; onto: string; after: string };
/** Git compares two series that each start somewhere: a rebase from the very first commit has no start. */
export const canCompare = (record: RebaseRecord | undefined): record is FinishedRebase =>
  record !== undefined && record.after !== null && record.from !== null && record.onto !== null;
