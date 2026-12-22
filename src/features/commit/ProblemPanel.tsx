import i18n from "i18next";
import { CircleAlert, X } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button, IconButton, toast } from "@/components";
import { hasCommand, runCommand } from "@/extensions";
import { isErrorKind } from "@/ipc/errorKind";
import type { GitError } from "@/ipc/errors";
import type { RepoId } from "@/ipc/types";
import { type Problem, useCommitSession } from "./store";
import type { CommitFormState } from "./useCommitForm";

type Topic = "hook" | "signing" | "nothing" | "conflicts" | "identity";

function topicOf(error: GitError): Topic {
  if (isErrorKind(error, "hookFailed")) return "hook";
  if (isErrorKind(error, "signingFailed")) return "signing";
  if (isErrorKind(error, "nothingToCommit")) return "nothing";
  return isErrorKind(error, "identityMissing") ? "identity" : "conflicts";
}

/** What programs print for a terminal, without its colours. */
export const withoutColours = (text: string) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: that is what they are
  text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r(?!\n)/g, "\n");

async function copy(text: string) {
  await navigator.clipboard.writeText(text);
  toast({ title: i18n.t("components:copied"), tone: "success", duration: 2000 });
}

/** Why git refused, what it means, and the ways out. Nothing is lost: the message stays. */
export function ProblemPanel({
  repoId,
  problem,
  form,
}: {
  repoId: RepoId;
  problem: Problem;
  form: CommitFormState;
}) {
  const { t } = useTranslation("commit");
  const { setProblem, setOptionsOpen } = useCommitSession.getState();
  const { error, pushes } = problem;
  const topic = topicOf(error);
  // The form for the identity is already there.
  if (topic === "identity" && form.plan.obstacle === "identity") return null;
  const output = withoutColours(error.detail);
  const actions: Record<Topic, ReactNode> = {
    hook: (
      <>
        <Button size="sm" variant="primary" onClick={() => void form.send(pushes)}>
          {t("problem.retry")}
        </Button>
        <Button
          size="sm"
          title={t("problem.skipHelp")}
          onClick={() => void form.send(pushes, { noVerify: true })}
        >
          {t("problem.skip")}
        </Button>
      </>
    ),
    signing: (
      <>
        <Button size="sm" variant="primary" onClick={() => void form.send(pushes)}>
          {t("problem.retry")}
        </Button>
        <Button size="sm" onClick={() => void form.send(pushes, { signing: { type: "never" } })}>
          {t("problem.unsigned")}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOptionsOpen(true)}>
          {t("problem.signingOptions")}
        </Button>
      </>
    ),
    nothing: (
      <Button size="sm" onClick={() => void form.send(pushes, { allowEmpty: true })}>
        {t("problem.empty")}
      </Button>
    ),
    conflicts: hasCommand("conflicts.open") && (
      <Button size="sm" variant="primary" onClick={() => void runCommand("conflicts.open")}>
        {t("resolve")}
      </Button>
    ),
    identity: (
      <Button size="sm" variant="primary" onClick={() => void form.send(pushes)}>
        {t("problem.retry")}
      </Button>
    ),
  };
  const hasOutput = topic === "hook" || topic === "signing" || topic === "identity";
  return (
    <section
      role="alert"
      aria-label={t(`problem.${topic}.title`)}
      className="rounded-control border border-danger/40 bg-removed-soft"
    >
      <div className="flex items-start gap-2 py-2 pr-1.5 pl-3">
        <CircleAlert className="mt-0.5 size-icon shrink-0 text-danger" aria-hidden />
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold">{t(`problem.${topic}.title`)}</h3>
          <p className="text-pretty text-sm">{t(`problem.${topic}.help`)}</p>
        </div>
        <IconButton icon={X} size="sm" label={t("problem.close")} onClick={() => setProblem(repoId, null)} />
      </div>
      {hasOutput && output !== "" && (
        <pre
          // biome-ignore lint/a11y/noNoninteractiveTabindex: scrolls with the keyboard
          tabIndex={0}
          className="max-h-40 select-text overflow-auto whitespace-pre-wrap break-words border-danger/25 border-y bg-surface px-3 py-2 font-mono text-xs [@media(max-height:760px)]:max-h-24"
        >
          {output}
        </pre>
      )}
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        {actions[topic]}
        {hasOutput && output !== "" && (
          <Button size="sm" variant="ghost" onClick={() => void copy(output)}>
            {t("problem.copy")}
          </Button>
        )}
      </div>
    </section>
  );
}
