import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { CopyDetection } from "@/bindings/CopyDetection";
import type { RepoId } from "@/ipc/types";
import type { Step } from "./model";

export const viewId = "blame";

export interface Choices {
  ignoreWhitespace: boolean;
  detect: CopyDetection | "none";
  useIgnoreFile: boolean;
  noConfiguredIgnores: boolean;
}

interface Session {
  /** What is shown, after what was left to get there. */
  trail: Step[];
  /** Commits looked through, by full id. */
  ignored: string[];
}

export const emptySession: Session = { trail: [], ignored: [] };

interface Store {
  repos: Record<RepoId, Session>;
  choices: Choices;
  /** Starts over on a file. */
  open: (repoId: RepoId, step: Step) => void;
  /** Goes further back, remembering the line that was left. */
  go: (repoId: RepoId, from: number, step: Step) => void;
  back: (repoId: RepoId) => void;
  /** Another version of the same file, without going back to it later. */
  replace: (repoId: RepoId, step: Step) => void;
  ignore: (repoId: RepoId, oids: string[]) => void;
  setChoices: (choices: Partial<Choices>) => void;
}

export const useBlameStore = create<Store>()(
  persist(
    (set) => {
      const update = (repoId: RepoId, change: (session: Session) => Partial<Session>) =>
        set(({ repos }) => {
          const session = repos[repoId] ?? emptySession;
          return { repos: { ...repos, [repoId]: { ...session, ...change(session) } } };
        });
      return {
        repos: {},
        choices: { ignoreWhitespace: false, detect: "none", useIgnoreFile: true, noConfiguredIgnores: false },
        open: (repoId, step) => update(repoId, () => ({ trail: [step] })),
        go: (repoId, from, step) =>
          update(repoId, ({ trail }) => {
            const current = trail.at(-1);
            return { trail: [...trail.slice(0, -1), ...(current ? [{ ...current, line: from }] : []), step] };
          }),
        back: (repoId) =>
          update(repoId, ({ trail }) => ({ trail: trail.length > 1 ? trail.slice(0, -1) : trail })),
        replace: (repoId, step) => update(repoId, ({ trail }) => ({ trail: [...trail.slice(0, -1), step] })),
        ignore: (repoId, ignored) => update(repoId, () => ({ ignored })),
        setChoices: (choices) => set((state) => ({ choices: { ...state.choices, ...choices } })),
      };
    },
    // What was looked at belongs to the session; how to blame is a preference.
    { name: "blame", version: 1, partialize: ({ choices }) => ({ choices }) },
  ),
);
