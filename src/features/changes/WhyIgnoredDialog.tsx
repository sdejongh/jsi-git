import { useDeferredValue, useState } from "react";
import { useTranslation } from "react-i18next";
import type { IgnoreExplanation } from "@/bindings/IgnoreExplanation";
import { Button, Dialog, Explain, Field, Input, useDialogHandle } from "@/components";
import { useIgnoreExplanation } from "@/ipc/file";
import type { RepoId } from "@/ipc/types";
import { isValidPath } from "./RenameDialog";

/** Which rule hides a file, and where it is written. */
export function RuleExplanation({ explanation }: { explanation: IgnoreExplanation }) {
  const { t } = useTranslation("changes");
  const { ignored, rule } = explanation;
  const key = ignored
    ? "why.ignored"
    : rule === null
      ? "why.noRule"
      : rule.pattern.startsWith("!")
        ? "why.broughtBack"
        : "why.tracked";
  return (
    <div className="rounded-control border border-line bg-canvas p-3.5 text-left">
      <p className="font-medium">{t(key)}</p>
      {rule && (
        <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted">{t("why.rule")}</dt>
          <dd className="select-text break-all font-mono">{rule.pattern}</dd>
          <dt className="text-muted">{t("why.source")}</dt>
          <dd className="select-text break-all">{t("why.line", { file: rule.source, line: rule.line })}</dd>
        </dl>
      )}
      {!ignored && rule && !rule.pattern.startsWith("!") && (
        <p className="mt-2 text-pretty text-muted text-sm">{t("why.trackedHelp")}</p>
      )}
    </div>
  );
}

export function WhyIgnoredDialog({ repoId, path: initial = "" }: { repoId: RepoId; path?: string }) {
  const { t } = useTranslation("changes");
  const { open, close } = useDialogHandle();
  const [text, setText] = useState(initial);
  const path = useDeferredValue(text.trim());
  const isValid = isValidPath(path.replace(/\/$/, ""));
  const { data, error } = useIgnoreExplanation(repoId, isValid ? path : "");
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("why.title")}
      footer={<Button onClick={() => close()}>{t("close")}</Button>}
    >
      <div className="flex flex-col gap-4">
        <Explain>{t("why.guidance")}</Explain>
        <Field
          label={t("why.path")}
          help={t("why.pathHelp")}
          error={error ? error.message : path !== "" && !isValid ? t("rename.invalid") : undefined}
        >
          <Input mono value={text} onChange={(event) => setText(event.target.value)} />
        </Field>
        <div aria-live="polite">{isValid && data && <RuleExplanation explanation={data} />}</div>
      </div>
    </Dialog>
  );
}
