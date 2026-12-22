import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Dialog, Field, Input, useDialogHandle } from "@/components";
import type { RepoId, StashEntry } from "@/ipc/types";
import { rename } from "./actions";
import { titleOf } from "./model";

export function RenameStashDialog({ repoId, stash }: { repoId: RepoId; stash: StashEntry }) {
  const { t } = useTranslation("stash");
  const { open, close } = useDialogHandle();
  const { text, isAutomatic } = titleOf(stash);
  const [message, setMessage] = useState(isAutomatic ? "" : text);
  const ready = message.trim() !== "" && message.trim() !== text;
  const submit = () => {
    if (!ready) return;
    close();
    void rename(repoId, stash, message.trim());
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      size="sm"
      title={t("rename.title")}
      onSubmit={submit}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {t("rename.submit")}
          </Button>
        </>
      }
    >
      <Field label={t("create.message")} help={stash.index > 0 ? t("rename.moves") : undefined}>
        <Input
          autoFocus
          value={message}
          placeholder={text}
          onChange={({ target }) => setMessage(target.value)}
        />
      </Field>
    </Dialog>
  );
}
