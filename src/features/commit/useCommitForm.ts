import { useEffect, useMemo } from "react";
import { useIdentity, useMessageTemplate, usePreparedMessage, useSigningConfig } from "@/ipc/commit";
import { useRepository } from "@/ipc/repo";
import { useChangedFiles } from "@/ipc/stage";
import type { RepoId } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { isSameMessage, noMessage, splitMessage, splitTemplate } from "./message";
import { activeOptions, makePlan, type Situation } from "./plan";
import {
  commitPreferences,
  type Draft,
  isWritten,
  leaveAim,
  updateDraft,
  useCommitSession,
  useDraft,
} from "./store";
import { submit } from "./submit";

/** The form of a repository: what is written, what it would do, and how to do it. */
export function useCommitForm(repoId: RepoId) {
  const repo = useRepository(repoId);
  const mode = useSettings((state) => state.mode);
  const draft = useDraft(repoId);
  const preferences = commitPreferences.use();
  const isBusy = useCommitSession((state) => state.busy[repoId] ?? false);
  const { files } = useChangedFiles(repoId);
  const { data: identity } = useIdentity(repoId);
  const { data: signing } = useSigningConfig(repoId);
  const { data: template } = useMessageTemplate(repoId);
  const { data: prepared } = usePreparedMessage(repoId, true);

  const counts = useMemo(() => {
    let [staged, others, conflicts] = [0, 0, 0];
    for (const file of files ?? []) {
      if (file.kind === "conflicted") conflicts++;
      else if (file.staged !== null) staged++;
      else if (file.kind !== "ignored") others++;
    }
    return { staged, others, conflicts };
  }, [files]);

  // The text git or a template proposes, unless the user is writing.
  useEffect(() => {
    if (isBusy || template === undefined || prepared === undefined) return;
    if (draft.aim.type !== "new" || isWritten(draft)) return;
    const proposed: Draft["proposed"] = prepared
      ? { ...splitMessage(prepared.message), from: "prepared" }
      : template
        ? { ...splitTemplate(template.text, template.commentPrefix), from: "template" }
        : null;
    const isKnown =
      draft.proposed?.from === proposed?.from &&
      isSameMessage(draft.proposed ?? noMessage, proposed ?? noMessage);
    if (!isKnown) {
      const { summary, description } = proposed ?? noMessage;
      updateDraft(repoId, { summary, description, proposed });
    }
  }, [repoId, isBusy, draft, template, prepared]);

  // Somebody committed elsewhere: what was the last commit no longer is.
  const headSha = repo?.headSha;
  const { aim } = draft;
  useEffect(() => {
    if (isBusy || !headSha || aim.type !== "amend" || aim.oid === headSha) return;
    if (isSameMessage(draft, aim.original)) leaveAim(repoId);
    else updateDraft(repoId, { aim: { type: "new" }, resetAuthor: false });
  }, [repoId, isBusy, headSha, aim, draft]);

  const operation = repo?.operation ?? null;
  const situation: Situation = {
    mode,
    ...counts,
    operation: operation?.kind ?? null,
    isSeries: (operation?.total ?? 1) > 1,
    hasHead: headSha != null,
    hasIdentity: identity ? identity.name !== null && identity.email !== null : null,
    whenNothingStaged: preferences.whenNothingStaged,
  };
  const plan = makePlan(draft, situation);
  // Amending what others may have: git can only push it by force.
  const isPublished = aim.type === "amend" && repo != null && repo.upstream !== null && repo.ahead === 0;
  const signoff = preferences.signoff;
  const willSign =
    draft.signing.type === "always" || (draft.signing.type === "default" && signing?.signsCommits === true);
  return {
    repo,
    mode,
    draft,
    plan,
    counts,
    isBusy,
    identity,
    signing,
    template: template ?? null,
    isPublished,
    signoff: draft.signoff ?? signoff,
    options: activeOptions(draft, signoff),
    /** The signature cannot work with the configuration as it is. */
    signingProblem: willSign && draft.signing.type === "default" ? (signing?.problem ?? null) : null,
    /** Nothing to commit, and nothing asked: the form would only be in the way. */
    isIdle:
      files !== undefined &&
      files.length === 0 &&
      aim.type === "new" &&
      !draft.allowEmpty &&
      plan.action !== "finish",
    /** Conflicts have to be resolved, then something else than this form goes on. */
    isWaiting: plan.isAside && counts.conflicts > 0 && aim.type === "new" && !isWritten(draft),
    isLoading: files === undefined || !repo,
    update: (values: Partial<Draft>) => updateDraft(repoId, values),
    send: (pushes: boolean, overrides: Partial<Draft> = {}) =>
      submit({
        repoId,
        draft: { ...draft, ...overrides },
        plan: makePlan({ ...draft, ...overrides }, situation),
        signoff,
        template: template ?? null,
        pushes,
      }),
  };
}

export type CommitFormState = ReturnType<typeof useCommitForm>;
