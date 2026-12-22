import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { PullRequest } from "@/bindings/forge/PullRequest";
import type { ReviewVerdict } from "@/bindings/forge/ReviewVerdict";
import { Button, Dialog, Field, RadioList, useDialogHandle } from "@/components";
import { type Hosted, MarkdownInput, reportWarnings, runOnPlatform, useDraft } from "@/components/forge";
import { reviewPull } from "@/ipc/forge";
import { namesOf } from "./actions";
import { baseOf } from "./Conversation";

/** Approves, asks for changes, or only comments. */
export function ReviewDialog({ hosted, pull }: { hosted: Hosted; pull: PullRequest }) {
  const { t } = useTranslation("pulls");
  const { open, close } = useDialogHandle();
  const { account } = hosted;
  const isOwn = pull.author?.login === account.login;
  const [verdict, setVerdict] = useState<ReviewVerdict>(isOwn ? "comment" : "approve");
  const [body, setBody] = useDraft(`${hosted.accountId}/${hosted.repo.name}/review/${pull.number}`);
  const names = namesOf(hosted, pull);
  const needsText = verdict !== "approve";
  const ready = !needsText || body.trim() !== "";
  const verdicts: ReviewVerdict[] = account.capabilities.requestChanges
    ? ["approve", "requestChanges", "comment"]
    : ["approve", "comment"];
  const submit = async () => {
    if (!ready) return;
    close();
    const outcome = await runOnPlatform({
      place: hosted,
      title: t("review.running", names),
      run: () =>
        reviewPull(hosted, pull.number, {
          verdict,
          body: body.trim(),
          comments: [],
          commitSha: pull.headSha,
        }),
      success: t(`review.done.${verdict}`, names),
      reads: [["pulls"]],
    });
    if (!outcome) return;
    setBody("");
    reportWarnings(outcome.warnings);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("review.title", names)}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {t(`review.submit.${verdict}`)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5 compact:gap-3">
        <RadioList<ReviewVerdict>
          label={t("review.verdict")}
          value={verdict}
          onValueChange={setVerdict}
          options={verdicts.map((value) => ({
            value,
            label: t(`review.${value}`),
            help: isOwn && value !== "comment" ? t("review.own", names) : t(`review.${value}Help`),
            disabled: isOwn && value !== "comment",
          }))}
        />
        <Field label={t("review.body")} required={needsText} optional={!needsText}>
          <MarkdownInput
            value={body}
            onChange={setBody}
            base={baseOf(pull)}
            label={t("review.body")}
            rows={5}
            onSubmit={() => void submit()}
          />
        </Field>
      </div>
    </Dialog>
  );
}
