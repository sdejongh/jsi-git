import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotesMergeStrategy } from "@/bindings/NotesMergeStrategy";
import { Button, Dialog, Field, RadioList, Select, useDialogHandle } from "@/components";
import type { RepoId } from "@/ipc/types";
import { mergeInto } from "./actions";
import { shortName } from "./namespaces";

const strategies: NotesMergeStrategy[] = ["manual", "union", "ours", "theirs", "catSortUniq"];

export function MergeDialog({
  repoId,
  namespace,
  sources,
}: {
  repoId: RepoId;
  namespace: string;
  sources: readonly string[];
}) {
  const { t } = useTranslation("notes");
  const { open, close } = useDialogHandle();
  const [source, setSource] = useState(sources[0] ?? "");
  const [strategy, setStrategy] = useState<NotesMergeStrategy>("manual");
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("merge.title", { name: shortName(namespace) })}
      description={t("merge.help")}
      onSubmit={async () => {
        if (await mergeInto(repoId, namespace, source, strategy)) close();
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!source}>
            {t("merge.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field label={t("merge.source")}>
          <Select
            value={source}
            onValueChange={setSource}
            options={sources.map((value) => ({ value, label: shortName(value) }))}
          />
        </Field>
        <RadioList<NotesMergeStrategy>
          label={t("merge.strategy")}
          value={strategy}
          onValueChange={setStrategy}
          options={strategies.map((value) => ({
            value,
            label: t(`merge.${value}.label`),
            help: t(`merge.${value}.help`),
          }))}
        />
      </div>
    </Dialog>
  );
}
