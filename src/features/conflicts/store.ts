import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { ConflictedFile } from "@/bindings/ConflictedFile";
import type { Operation } from "@/bindings/Operation";
import type { RepoPath } from "@/bindings/RepoPath";
import type { RepoId } from "@/ipc/types";
import type { SimpleChoice } from "./model/regions";

/*
 * Light state shared by the list, the banner and the commands. Nothing here may import CodeMirror, which is
 * only loaded with the editor.
 */

/* ------------------------------------------------------ files already done */

/** Git forgets a file once it is resolved, so the files seen in conflict are remembered for the count. */
interface Seen {
  /** Identifies the step of the operation: the next commit of a rebase starts another count. */
  step: string;
  paths: RepoPath[];
  /** All were resolved. Without an operation, the next conflicts have nothing to do with these. */
  done: boolean;
  /** The names git wrote in the files. They go away with the last conflict, but the texts still need them. */
  labels: Labels | null;
}

export interface Labels {
  ours: string;
  theirs: string;
}

export const stepOf = (operation: Operation | null): string =>
  operation ? [operation.kind, operation.step, operation.onto, ...operation.commits].join(" ") : "";

export function remember(
  seen: Seen | undefined,
  step: string,
  paths: readonly RepoPath[],
  labels: Labels | null = null,
): Seen {
  const done = paths.length === 0;
  const isSame = seen && seen.step === step && !(step === "" && seen.done && !done);
  if (!isSame) return { step, paths: [...paths], done, labels };
  const added = paths.filter((path) => !seen.paths.includes(path));
  const isKnown = labels === null || seen.labels?.theirs === labels.theirs;
  if (added.length === 0 && seen.done === done && isKnown) return seen;
  return { step, paths: [...seen.paths, ...added], done, labels: labels ?? seen.labels };
}

interface SeenState {
  repos: Record<RepoId, Seen>;
  remember: (repoId: RepoId, step: string, paths: readonly RepoPath[], labels: Labels | null) => void;
}

export const useSeenConflicts = create<SeenState>()(
  persist(
    (set, get) => ({
      repos: {},
      remember: (repoId, step, paths, labels) => {
        const before = get().repos[repoId];
        const next = remember(before, step, paths, labels);
        if (next === before) return;
        set((state) => ({ repos: { ...state.repos, [repoId]: next } }));
        // The choices made for another commit mean nothing here.
        if (before && before.step !== next.step) dropDrafts(repoId);
      },
    }),
    { name: "conflicts", version: 1, partialize: ({ repos }) => ({ repos }) },
  ),
);

const none: RepoPath[] = [];

/** The files resolved since the operation stopped here. */
export function useResolvedPaths(repoId: RepoId, files: readonly ConflictedFile[] | undefined): RepoPath[] {
  const seen = useSeenConflicts((state) => state.repos[repoId]);
  if (!seen || !files) return none;
  return seen.paths.filter((path) => !files.some((file) => file.path === path));
}

/* -------------------------------------------------------- unsaved choices */

export interface DraftProgress {
  chosen: number;
  total: number;
}

const draftKey = (repoId: RepoId, path: RepoPath) => `${repoId}\n${path}`;

/** How far each open file is, for the list. The choices themselves live with the editor. */
export const useDrafts = create<{ drafts: Record<string, DraftProgress> }>(() => ({ drafts: {} }));

export function publishDraft(repoId: RepoId, path: RepoPath, progress: DraftProgress | null): void {
  useDrafts.setState((state) => {
    const key = draftKey(repoId, path);
    const { [key]: before, ...others } = state.drafts;
    if (!progress) return before ? { drafts: others } : state;
    if (before?.chosen === progress.chosen && before.total === progress.total) return state;
    return { drafts: { ...others, [key]: progress } };
  });
}

function dropDrafts(repoId: RepoId): void {
  useDrafts.setState(({ drafts }) => ({
    drafts: Object.fromEntries(Object.entries(drafts).filter(([key]) => !key.startsWith(`${repoId}\n`))),
  }));
}

export const useDraftProgress = (repoId: RepoId, path: RepoPath): DraftProgress | undefined =>
  useDrafts((state) => state.drafts[draftKey(repoId, path)]);

/* --------------------------------------------------- the editor on screen */

/** What shortcuts and palette commands can do with the file on screen. */
export interface ActiveEditor {
  repoId: RepoId;
  choose: (choice: SimpleChoice) => void;
  move: (step: 1 | -1) => void;
  /** Tells whether the key was for the editor. If not, it means the last operation of git. */
  undo: () => boolean;
  redo: () => boolean;
  finish: () => void;
  hasBase: () => boolean;
}

let active: ActiveEditor | null = null;

/** Declares the editor on screen. Returns the function that withdraws it. */
export function setActiveEditor(editor: ActiveEditor): () => void {
  active = editor;
  return () => {
    if (active === editor) active = null;
  };
}

export const getActiveEditor = (repoId: RepoId): ActiveEditor | null =>
  active?.repoId === repoId ? active : null;

/* --------------------------------------------------------- external tools */

export interface RunningTool {
  repoId: RepoId;
  path: RepoPath;
  /** Null for the one configured in git. */
  tool: string | null;
  /** To cancel it. */
  opId: string;
}

/** The external tool that is open, if any. */
export const useRunningTool = create<{
  running: RunningTool | null;
  start: (tool: RunningTool) => void;
  stop: (opId: string) => void;
}>((set) => ({
  running: null,
  start: (running) => set({ running }),
  stop: (opId) => set((state) => (state.running?.opId === opId ? { running: null } : state)),
}));
