import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { CommitIdentity } from "@/bindings/CommitIdentity";
import type { Signing } from "@/bindings/Signing";
import type { Trailer } from "@/bindings/Trailer";
import type { GitError } from "@/ipc/errors";
import type { RepoId } from "@/ipc/types";
import { createPreferences } from "@/stores/settings";
import { isSameMessage, type Message, noMessage } from "./message";

/** What the form makes. */
export type Aim =
  | { type: "new" }
  /** Replaces the last commit. `original` is its message, `kept` the one that was being written. */
  | { type: "amend"; oid: string; original: Message; kept: Message }
  /** A correction, that a later rebase melts into an older commit. */
  | { type: "older"; oid: string; subject: string; how: "fixup" | "squash" | "rewrite"; kept: Message };

export interface Draft extends Message {
  aim: Aim;
  coAuthors: CommitIdentity[];
  trailers: Trailer[];
  /** Null follows the preference. */
  signoff: boolean | null;
  signing: Signing;
  author: CommitIdentity | null;
  /** Values of `<input type="datetime-local">`, "" for now. */
  authorDate: string;
  committerDate: string;
  resetAuthor: boolean;
  allowEmpty: boolean;
  noVerify: boolean;
  /** The text the form proposed by itself: a template, or the message git prepared. */
  proposed: (Message & { from: "template" | "prepared" }) | null;
}

export const emptyDraft: Draft = {
  ...noMessage,
  aim: { type: "new" },
  coAuthors: [],
  trailers: [],
  signoff: null,
  signing: { type: "default" },
  author: null,
  authorDate: "",
  committerDate: "",
  resetAuthor: false,
  allowEmpty: false,
  noVerify: false,
  proposed: null,
};

/** How many commits can give their message back. */
const MAX_SENT = 30;

interface DraftState {
  drafts: Record<RepoId, Draft>;
  /** What made the last commits, newest first: undoing one gives it back. */
  sent: { repoId: RepoId; oid: string; draft: Draft }[];
  update: (repoId: RepoId, values: Partial<Draft>) => void;
  /** After a commit: empties the form, or brings back what was being written before a correction. */
  finish: (repoId: RepoId, oid: string, draft: Draft) => void;
}

/**
 * What is being written in each repository. Survives everything, including closing the application. Kept by
 * the page and not in the settings, because it changes with each key.
 */
export const useDrafts = create<DraftState>()(
  persist(
    (set) => ({
      drafts: {},
      sent: [],
      update: (repoId, values) =>
        set(({ drafts }) => ({
          drafts: { ...drafts, [repoId]: { ...(drafts[repoId] ?? emptyDraft), ...values } },
        })),
      finish: (repoId, oid, draft) =>
        set(({ drafts: { [repoId]: _, ...drafts }, sent }) => {
          const { aim, proposed } = draft;
          if (aim.type !== "new") drafts[repoId] = { ...emptyDraft, ...aim.kept, proposed };
          const others = sent.filter((item) => item.oid !== oid);
          return { drafts, sent: [{ repoId, oid, draft }, ...others].slice(0, MAX_SENT) };
        }),
    }),
    { name: "commit-drafts", version: 1, partialize: ({ drafts, sent }) => ({ drafts, sent }) },
  ),
);

export const getDraft = (repoId: RepoId): Draft => useDrafts.getState().drafts[repoId] ?? emptyDraft;
export const useDraft = (repoId: RepoId): Draft => useDrafts((state) => state.drafts[repoId] ?? emptyDraft);
export const updateDraft = (repoId: RepoId, values: Partial<Draft>) =>
  useDrafts.getState().update(repoId, values);

/** Whether the text comes from the user, and must not be replaced. */
export const isWritten = (draft: Draft) =>
  !isSameMessage(draft, noMessage) && !(draft.proposed && isSameMessage(draft, draft.proposed));

const isSameDraft = (a: Draft, b: Draft) => isSameMessage(a, b) && a.aim.type === b.aim.type;

/** Gives back what made a commit that was undone, unless the user has started something else. */
export function giveBack(repoId: RepoId, oid: string): void {
  const sent = useDrafts.getState().sent.find((item) => item.repoId === repoId && item.oid === oid);
  const current = getDraft(repoId);
  if (!sent || current.aim.type !== "new") return;
  const { aim } = sent.draft;
  const isKept = aim.type !== "new" && isSameMessage(current, aim.kept);
  if (!isWritten(current) || isKept) updateDraft(repoId, sent.draft);
}

/** The commit is there again: takes back what `giveBack` gave, unless it was changed. */
export function takeBack(repoId: RepoId, oid: string): void {
  const { sent, finish } = useDrafts.getState();
  const own = sent.find((item) => item.repoId === repoId && item.oid === oid);
  if (own && isSameDraft(getDraft(repoId), own.draft)) finish(repoId, oid, own.draft);
}

/** Back to an ordinary commit, with the message that was being written before. */
export function leaveAim(repoId: RepoId): void {
  const { aim } = getDraft(repoId);
  if (aim.type !== "new") updateDraft(repoId, { ...aim.kept, aim: { type: "new" }, resetAuthor: false });
}

/** What was being written for an ordinary commit, whatever the form does now. */
export const keptMessage = ({ aim, summary, description }: Draft): Message =>
  aim.type === "new" ? { summary, description } : aim.kept;

/* --------------------------------------------------------------- preferences */

interface Preferences {
  /** Outside of Guided, which always offers to commit everything. */
  whenNothingStaged: "commitAll" | "wait";
  signoff: boolean;
  /** What the main button does. */
  pushes: boolean;
}

export const commitPreferences = createPreferences<Preferences>("commit", {
  whenNothingStaged: "wait",
  signoff: false,
  pushes: false,
});

/* ------------------------------------------------------------------- session */

/** Why the last attempt failed, when the form can explain it. */
export interface Problem {
  error: GitError;
  pushes: boolean;
}

interface SessionState {
  problems: Record<RepoId, Problem | null>;
  busy: Record<RepoId, boolean>;
  /** Text fields and options that were opened, by repository. */
  coAuthorsOpen: Record<RepoId, boolean>;
  optionsOpen: boolean;
  setProblem: (repoId: RepoId, problem: Problem | null) => void;
  setBusy: (repoId: RepoId, isBusy: boolean) => void;
  setCoAuthorsOpen: (repoId: RepoId, isOpen: boolean) => void;
  setOptionsOpen: (isOpen: boolean) => void;
}

export const useCommitSession = create<SessionState>()((set) => ({
  problems: {},
  busy: {},
  coAuthorsOpen: {},
  optionsOpen: false,
  setProblem: (repoId, problem) => set(({ problems }) => ({ problems: { ...problems, [repoId]: problem } })),
  setBusy: (repoId, isBusy) => set(({ busy }) => ({ busy: { ...busy, [repoId]: isBusy } })),
  setCoAuthorsOpen: (repoId, isOpen) =>
    set(({ coAuthorsOpen }) => ({ coAuthorsOpen: { ...coAuthorsOpen, [repoId]: isOpen } })),
  setOptionsOpen: (optionsOpen) => set({ optionsOpen }),
}));
