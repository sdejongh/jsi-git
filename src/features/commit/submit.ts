import i18n from "i18next";
import type { CommitOptions } from "@/bindings/CommitOptions";
import type { MessageTemplate } from "@/bindings/MessageTemplate";
import { formatCommand } from "@/components";
import { runCommand, runOperation } from "@/extensions";
import { createCommit, createFixup } from "@/ipc/commit";
import { isErrorKind } from "@/ipc/errorKind";
import type { GitError } from "@/ipc/errors";
import { stageAll, unstageAll } from "@/ipc/stage";
import type { RepoId } from "@/ipc/types";
import { type Plan, toFixupKind, toOptions } from "./plan";
import { type Draft, updateDraft, useCommitSession, useDrafts } from "./store";

/** The command that does the same, for the activity panel. */
function describe(draft: Draft, options: CommitOptions): string {
  const { aim } = draft;
  const older = aim.type === "older" ? aim : null;
  const how = older && { fixup: "", squash: "", rewrite: "amend:" }[older.how];
  return formatCommand(
    "commit",
    options.amend && "--amend",
    older && `--${older.how === "squash" ? "squash" : "fixup"}=${how}${older.oid.slice(0, 8)}`,
    options.signoff && "--signoff",
    options.signing?.type === "always" && "--gpg-sign",
    options.signing?.type === "never" && "--no-gpg-sign",
    options.allowEmpty && draft.allowEmpty && "--allow-empty",
    options.noVerify && "--no-verify",
    options.message !== undefined && `--message=${options.message}`,
  );
}

/** Failures that the form explains itself, next to the button. */
const explained = (error: GitError) =>
  isErrorKind(error, "hookFailed", "signingFailed", "identityMissing", "nothingToCommit", "unmergedFiles");

export interface Submission {
  repoId: RepoId;
  draft: Draft;
  plan: Plan;
  signoff: boolean;
  template: MessageTemplate | null;
  /** Pushes once the commit is made. */
  pushes: boolean;
}

export async function submit({
  repoId,
  draft,
  plan,
  signoff,
  template,
  pushes,
}: Submission): Promise<boolean> {
  const session = useCommitSession.getState();
  if (session.busy[repoId]) return false;
  const options = toOptions(draft, plan, { signoff, template });
  const { aim } = draft;
  const isAmend = aim.type === "amend";
  const kind = isAmend ? "amend" : aim.type === "older" ? "correct" : "commit";
  session.setBusy(repoId, true);
  session.setProblem(repoId, null);
  try {
    const result = await runOperation({
      repoId,
      title: i18n.t(`commit:run.${kind}`),
      command: describe(draft, options),
      run: async (opId) => {
        if (plan.stagesAll) await stageAll(repoId);
        try {
          return aim.type === "older"
            ? await createFixup(repoId, aim.oid, toFixupKind(draft, plan), options, opId)
            : await createCommit(repoId, options, opId);
        } catch (error) {
          // As it was: nothing was chosen, and a failure must not choose.
          if (plan.stagesAll) await unstageAll(repoId).catch(() => {});
          throw error;
        }
      },
      success: i18n.t(`commit:done.${kind}`, { summary: draft.summary.trim() }),
      // Once pushed, taking the commit back here would only make the branches diverge.
      undoable: !pushes,
      refresh: ["status", "refs", "operation", "stash"],
      onError: (error) => {
        if (!explained(error)) return false;
        useCommitSession.getState().setProblem(repoId, { error, pushes });
        return true;
      },
    });
    if (!result) return false;
    useDrafts.getState().clear(repoId);
    // The message that was being written before correcting another commit comes back.
    if (aim.type !== "new") updateDraft(repoId, { ...aim.kept, proposed: draft.proposed });
    session.setCoAuthorsOpen(repoId, false);
  } finally {
    useCommitSession.getState().setBusy(repoId, false);
  }
  if (pushes) await runCommand("shell.push", repoId);
  return true;
}
