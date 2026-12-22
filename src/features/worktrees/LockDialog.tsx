import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Worktree } from "@/bindings/Worktree";
import { Button, CommandPreview, Dialog, Field, formatCommand, Input, useDialogHandle } from "@/components";
import type { RepoId } from "@/ipc/types";
import { lock } from "./actions";
import { nameOf } from "./model";

export function LockDialog({ repoId, worktree }: { repoId: RepoId; worktree: Worktree }) {
  const { t } = useTranslation("worktrees");
  const { open, close } = useDialogHandle();
  const [typed, setReason] = useState("");
  const reason = typed.trim();
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("lock.title", { name: nameOf(worktree) })}
      description={t("lock.help")}
      onSubmit={() => {
        close();
        void lock(repoId, worktree, reason);
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary">
            {t("lock.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field label={t("lock.reason")} optional>
          <Input
            value={typed}
            placeholder={t("lock.placeholder")}
            onChange={({ target }) => setReason(target.value)}
          />
        </Field>
        <CommandPreview
          command={formatCommand("worktree", "lock", reason && `--reason=${reason}`, worktree.path)}
        />
      </div>
    </Dialog>
  );
}
