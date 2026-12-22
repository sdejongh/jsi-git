import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { MergeMethod } from "@/bindings/forge/MergeMethod";
import type { PullRequest } from "@/bindings/forge/PullRequest";
import {
  Banner,
  Button,
  Checkbox,
  Dialog,
  Disclosure,
  Field,
  Input,
  RadioList,
  Textarea,
  toast,
  useDialogHandle,
} from "@/components";
import { type Hosted, reportWarnings, runOnPlatform, useCommitStatus } from "@/components/forge";
import { runCommand } from "@/extensions";
import { getRepository, mergePull, usePlace } from "@/ipc/forge";
import { useViewPreference } from "@/stores/settings";
import { namesOf } from "./actions";
import { allowedMethods } from "./model";

const withMessage: MergeMethod[] = ["merge", "squash", "rebaseMerge"];

/** Says what merging does, and asks. Nothing here can undo it. */
export function MergeDialog({ hosted, pull }: { hosted: Hosted; pull: PullRequest }) {
  const { t } = useTranslation("pulls");
  const { open, close } = useDialogHandle();
  const { capabilities } = hosted.account;
  const { data: repository } = usePlace(hosted, ["repository"], getRepository);
  const status = useCommitStatus(hosted, pull.headSha).data;
  const methods = allowedMethods(capabilities.mergeMethods, repository?.mergeMethods);
  const [preferred, setPreferred] = useViewPreference<MergeMethod>("pulls.mergeMethod", "merge");
  const [chosen, setChosen] = useState(preferred);
  const method = methods.includes(chosen) ? chosen : (methods[0] ?? "merge");
  const canDelete = capabilities.deleteBranchOnMerge && !pull.fromFork;
  const [deletes, setDeletes] = useState(false);
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const names = namesOf(hosted, pull);
  const failing = status?.state === "failure";
  const running = status?.state === "running" || status?.state === "pending";
  const warning = pull.draft
    ? t("merge.draft", names)
    : pull.mergeable === false
      ? t("merge.conflicts")
      : failing
        ? t("merge.failing")
        : running
          ? t("merge.unfinished")
          : null;
  const submit = async () => {
    close();
    setPreferred(method);
    const hasMessage = withMessage.includes(method);
    const outcome = await runOnPlatform({
      place: hosted,
      title: t("merge.running", names),
      run: () =>
        mergePull(hosted, pull.number, {
          method,
          commitTitle: (hasMessage && title.trim()) || null,
          commitMessage: (hasMessage && message.trim()) || null,
          expectedHeadSha: pull.headSha,
          deleteBranch: canDelete && deletes,
        }),
    });
    if (!outcome) return;
    toast({
      tone: "success",
      title: t("merge.done", names),
      description: t("merge.fetchHelp", names),
      action: { label: t("merge.fetch"), onSelect: () => void runCommand("shell.fetch", hosted.repoId) },
    });
    reportWarnings(outcome.warnings);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("merge.title", names)}
      description={t("merge.help", names)}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={pull.draft}>
            {t("merge.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5 compact:gap-3">
        {warning && <Banner tone="warning" title={warning} className="rounded-control" />}
        <Field label={t("merge.method")}>
          <RadioList<MergeMethod>
            label={t("merge.method")}
            value={method}
            onValueChange={setChosen}
            options={methods.map((value) => ({
              value,
              label: t(`method.${value}`),
              help: t(`method.${value}Help`, names),
            }))}
          />
        </Field>
        {canDelete && (
          <Checkbox
            checked={deletes}
            onCheckedChange={setDeletes}
            label={t("merge.delete", names)}
            help={t("merge.deleteHelp")}
          />
        )}
        {withMessage.includes(method) && (
          <Disclosure title={t("merge.message")} defaultOpen={false}>
            <Field label={t("merge.commitTitle")} help={t("merge.messageHelp")} optional>
              <Input value={title} onChange={(event) => setTitle(event.target.value)} />
            </Field>
            <Field label={t("merge.commitBody")} optional>
              <Textarea value={message} onChange={(event) => setMessage(event.target.value)} />
            </Field>
          </Disclosure>
        )}
      </div>
    </Dialog>
  );
}
