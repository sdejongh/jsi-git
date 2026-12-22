import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, CommandPreview, Dialog, Field, formatCommand, Input, useDialogHandle } from "@/components";
import { useRemotes } from "@/ipc/remote";
import type { Remote, RepoId } from "@/ipc/types";
import { rename } from "./actions";
import { isRemoteName } from "./model";

export function RenameRemoteDialog({ repoId, remote }: { repoId: RepoId; remote: Remote }) {
  const { t } = useTranslation("remotes");
  const { open, close } = useDialogHandle();
  const others = useRemotes(repoId).data ?? [];
  const [name, setName] = useState(remote.name);
  const isTaken = others.some((other) => other.name === name && other.name !== remote.name);
  const isValid = isRemoteName(name);
  const ready = isValid && !isTaken && name !== remote.name;
  const submit = () => {
    if (!ready) return;
    close();
    void rename(repoId, remote.name, name);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      size="sm"
      title={t("rename.title", { name: remote.name })}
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
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field
          label={t("rename.name")}
          help={t("rename.help")}
          error={isTaken ? t("add.taken") : name !== "" && !isValid ? t("add.invalid") : undefined}
        >
          <Input mono autoFocus value={name} onChange={({ target }) => setName(target.value)} />
        </Field>
        <CommandPreview command={formatCommand("remote", "rename", remote.name, name || "…")} />
      </div>
    </Dialog>
  );
}
