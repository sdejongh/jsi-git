import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ConfigEntry } from "@/bindings/ConfigEntry";
import { Button, Dialog, Field, Input, useDialogHandle } from "@/components";
import type { RepoId } from "@/ipc/types";
import { changeSectionName } from "./actions";
import { sectionOf } from "./everyday";

/** Renames the group a setting belongs to, in the file that has it. */
export function RenameSectionDialog({ repoId, entry }: { repoId: RepoId; entry: ConfigEntry }) {
  const { t } = useTranslation("config");
  const { open, close } = useDialogHandle();
  const before = sectionOf(entry.key);
  const [name, setName] = useState(before);
  const next = name.trim();
  return (
    <Dialog
      open={open}
      onOpenChange={(isOpen) => !isOpen && close()}
      title={t("section.renameTitle", { name: before })}
      description={entry.origin}
      onSubmit={async () => {
        if (next === before || (next && (await changeSectionName(repoId, entry, next)))) close();
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!next}>
            {t("section.rename")}
          </Button>
        </>
      }
    >
      <Field label={t("section.name")} help={t("section.nameHelp")}>
        <Input mono value={name} onChange={(event) => setName(event.target.value)} />
      </Field>
    </Dialog>
  );
}
