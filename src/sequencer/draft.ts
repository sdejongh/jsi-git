/** The plan being edited in each repository. It lasts until it is started or closed, whatever the view shown. */
import { create } from "zustand";
import type { RebaseCommit } from "@/bindings/RebaseCommit";
import type { RebaseOptions } from "@/bindings/RebaseOptions";
import type { RebasePlan } from "@/bindings/RebasePlan";
import type { RebaseTarget } from "@/bindings/RebaseTarget";
import { getCommit } from "@/ipc/history";
import { planRebase } from "@/ipc/rebase";
import type { RepoId } from "@/ipc/types";
import { byOid, type Commits, type PlanItem, toItems } from "./plan";

export interface Draft {
  target: RebaseTarget;
  options: RebaseOptions;
  /** The tip when the plan was made. */
  head: string;
  /** The commits not rebased are those of this one. Null when all are. */
  base: string | null;
  /** What the commits are applied on. Null for the start of a history. */
  onto: string | null;
  list: RebaseCommit[];
  commits: Commits;
  initial: readonly PlanItem[];
  items: readonly PlanItem[];
  past: (readonly PlanItem[])[];
  future: (readonly PlanItem[])[];
}

const maxPast = 200;

/** Options given explicitly, so that the configuration of git does not change what was announced. */
export const planOptions = {
  rebaseMerges: true,
  updateRefs: true,
  autosquash: false,
  autostash: true,
} as const satisfies RebaseOptions;

/** Asks git for the steps. Changes nothing. */
export async function loadPlan(
  repoId: RepoId,
  target: RebaseTarget,
  options: RebaseOptions = planOptions,
  opId: string = crypto.randomUUID(),
): Promise<Draft> {
  const plan = await planRebase(repoId, target, options, opId);
  const oidOf = async (revision: string) =>
    /^[0-9a-f]{40,}$/.test(revision) ? revision : (await getCommit(repoId, revision)).commit.oid;
  const base = target.upstream === undefined ? null : await oidOf(target.upstream);
  const onto = target.onto !== undefined ? await oidOf(target.onto) : options.keepBase ? forkOf(plan) : base;
  const initial = toItems(plan.steps, plan.commits);
  return {
    target,
    options,
    head: plan.head,
    base,
    onto: onto ?? base,
    list: plan.commits,
    commits: byOid(plan.commits),
    initial,
    items: initial,
    past: [],
    future: [],
  };
}

/** With `keepBase`, the commits stay on the one they left. */
function forkOf({ steps, commits }: RebasePlan): string | null {
  const own = new Set(commits.map(({ commit }) => commit.oid));
  for (const step of steps) {
    if (step.type !== "pick") continue;
    const parent = commits.find(({ commit }) => commit.oid === step.commit)?.commit.parents[0];
    if (parent !== undefined && !own.has(parent)) return parent;
  }
  return null;
}

/** Everything from this commit on: the target of a plan that starts with it. */
export const targetFrom = (parents: readonly string[]): RebaseTarget =>
  parents[0] === undefined ? {} : { upstream: parents[0] };

interface Drafts {
  drafts: Record<RepoId, Draft | undefined>;
  open: (repoId: RepoId, draft: Draft) => void;
  close: (repoId: RepoId) => void;
  /** Records a change of the steps, which can be undone here. The same `field` twice counts for one. */
  change: (repoId: RepoId, items: readonly PlanItem[], field?: string) => void;
  /** Changes how the plan will run, without asking for it again. */
  setOptions: (repoId: RepoId, options: Partial<RebaseOptions>) => void;
  undo: (repoId: RepoId) => boolean;
  redo: (repoId: RepoId) => boolean;
}

/** Typing in a message makes one step to undo, not one for each letter. */
let lastField: string | undefined;

export const useDrafts = create<Drafts>()((set, get) => {
  const update = (repoId: RepoId, change: (draft: Draft) => Draft | undefined): boolean => {
    const draft = get().drafts[repoId];
    const next = draft && change(draft);
    if (!next) return false;
    set(({ drafts }) => ({ drafts: { ...drafts, [repoId]: next } }));
    return true;
  };
  return {
    drafts: {},
    open: (repoId, draft) => {
      lastField = undefined;
      set(({ drafts }) => ({ drafts: { ...drafts, [repoId]: draft } }));
    },
    close: (repoId) => set(({ drafts }) => ({ drafts: { ...drafts, [repoId]: undefined } })),
    change: (repoId, items, field) => {
      const isSame = field !== undefined && field === lastField;
      lastField = field;
      update(repoId, (draft) => ({
        ...draft,
        items,
        past: isSame ? draft.past : [...draft.past.slice(1 - maxPast), draft.items],
        future: [],
      }));
    },
    setOptions: (repoId, options) =>
      void update(repoId, (draft) => ({ ...draft, options: { ...draft.options, ...options } })),
    undo: (repoId) => {
      lastField = undefined;
      return update(repoId, (draft) => {
        const items = draft.past.at(-1);
        if (!items) return undefined;
        return { ...draft, items, past: draft.past.slice(0, -1), future: [draft.items, ...draft.future] };
      });
    },
    redo: (repoId) => {
      lastField = undefined;
      return update(repoId, (draft) => {
        const [items, ...future] = draft.future;
        if (!items) return undefined;
        return { ...draft, items, past: [...draft.past, draft.items], future };
      });
    },
  };
});

export const useDraft = (repoId: RepoId) => useDrafts((state) => state.drafts[repoId]);
