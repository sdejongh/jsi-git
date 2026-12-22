import type { CommitDetail } from "@/bindings/CommitDetail";
import { navigate } from "@/extensions";
import { getCommit } from "@/ipc/history";
import type { RepoId } from "@/ipc/types";
import { joinMessage, noMessage, splitMessage } from "./message";
import { type Aim, getDraft, keptMessage, updateDraft, useCommitSession } from "./store";

/** The view where the form is. */
export const changesView = "changes";
export const summaryId = "commit-summary";

export const messageOf = ({ commit, body }: CommitDetail) =>
  splitMessage(joinMessage({ summary: commit.subject, description: body }));

export function focusSummary(): void {
  // After the view and the form had a chance to appear.
  setTimeout(() => {
    const field = document.getElementById(summaryId) as HTMLInputElement | null;
    field?.focus();
    field?.setSelectionRange(0, 0);
  }, 60);
}

/** Changes the last commit: its message comes in the form. */
export async function startAmend(repoId: RepoId, headSha: string): Promise<void> {
  const draft = getDraft(repoId);
  if (draft.aim.type !== "amend") {
    const original = messageOf(await getCommit(repoId, "HEAD"));
    updateDraft(repoId, {
      ...original,
      aim: { type: "amend", oid: headSha, original, kept: keptMessage(getDraft(repoId)) },
    });
  }
  useCommitSession.getState().setProblem(repoId, null);
  navigate(changesView, {}, repoId);
  focusSummary();
}

/** Prepares a correction of an older commit. */
export async function startCorrection(
  repoId: RepoId,
  commit: { oid: string; subject: string },
  how: Extract<Aim, { type: "older" }>["how"] = "fixup",
): Promise<void> {
  const message = how === "rewrite" ? messageOf(await getCommit(repoId, commit.oid)) : noMessage;
  updateDraft(repoId, {
    ...message,
    aim: { type: "older", ...commit, how, kept: keptMessage(getDraft(repoId)) },
  });
  useCommitSession.getState().setProblem(repoId, null);
  navigate(changesView, {}, repoId);
  if (how !== "fixup") focusSummary();
}
