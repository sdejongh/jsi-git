import { create } from "zustand";
import { runOperation } from "@/extensions/actions";
import { runBisect, watchOutput } from "@/ipc/bisect";
import type { RepoId } from "@/ipc/types";
import { emptyForm, type StartForm } from "./model";

export const viewId = "bisect";

/** Only the end of a long output is kept. */
const KEPT = 100_000;

export interface Run {
  command: string;
  /** Set while the command runs. */
  opId: string | null;
  output: string;
}

interface Store {
  forms: Record<RepoId, StartForm>;
  runs: Record<RepoId, Run>;
  /** An answer is being recorded: a second click must not answer for the next commit. */
  marking: Record<RepoId, boolean>;
  setMarking: (repoId: RepoId, value: boolean) => void;
  edit: (repoId: RepoId, values: Partial<StartForm>) => void;
  setCommand: (repoId: RepoId, command: string) => void;
  /** Kept here so that the run and its output survive leaving the view. */
  run: (repoId: RepoId, title: string, preview: string) => Promise<void>;
}

export const emptyRun: Run = { command: "", opId: null, output: "" };

export const useBisectStore = create<Store>((set, get) => {
  const update = (repoId: RepoId, change: (run: Run) => Partial<Run>) =>
    set(({ runs }) => {
      const run = runs[repoId] ?? emptyRun;
      return { runs: { ...runs, [repoId]: { ...run, ...change(run) } } };
    });
  const append = (repoId: RepoId, text: string) =>
    update(repoId, ({ output }) => ({ output: `${output}${text}`.slice(-KEPT) }));
  return {
    forms: {},
    runs: {},
    marking: {},
    setMarking: (repoId, value) => set(({ marking }) => ({ marking: { ...marking, [repoId]: value } })),
    edit: (repoId, values) =>
      set(({ forms }) => ({ forms: { ...forms, [repoId]: { ...(forms[repoId] ?? emptyForm), ...values } } })),
    setCommand: (repoId, command) => update(repoId, () => ({ command })),
    run: async (repoId, title, preview) => {
      const command = get().runs[repoId]?.command.trim();
      if (!command || get().runs[repoId]?.opId) return;
      await runOperation({
        repoId,
        title,
        command: preview,
        refresh: ["status", "refs", "operation"],
        run: async (opId) => {
          update(repoId, () => ({ opId, output: "" }));
          const stop = watchOutput(opId, (text) => append(repoId, text));
          try {
            const result = await runBisect(repoId, command, opId);
            // The events may have been missed: the answer holds everything.
            update(repoId, ({ output }) => ({ output: output || result.output.slice(-KEPT) }));
          } finally {
            stop();
            update(repoId, () => ({ opId: null }));
          }
        },
      });
    },
  };
});
