import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Worktree } from "@/bindings/Worktree";
import {
  Button,
  Checkbox,
  CommandPreview,
  Dialog,
  Field,
  formatCommand,
  isAbsolutePath,
  joinPath,
  PathInput,
  useDialogHandle,
} from "@/components";
import type { RepoId } from "@/ipc/types";
import { move } from "./actions";
import { nameOf } from "./model";

export function MoveDialog({ repoId, worktree }: { repoId: RepoId; worktree: Worktree }) {
  const { t } = useTranslation("worktrees");
  const { open, close } = useDialogHandle();
  const [path, setPath] = useState(worktree.path);
  const [force, setForce] = useState(false);
  const isLocked = worktree.lockReason !== null;
  const ready = isAbsolutePath(path) && path.trim() !== worktree.path && (!isLocked || force);
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("move.title", { name: nameOf(worktree) })}
      description={t("move.help")}
      onSubmit={() => {
        if (!ready) return;
        close();
        void move(repoId, worktree, path.trim(), force);
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {t("move.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field label={t("move.path")} required>
          <PathInput
            kind="folder"
            title={t("add.choose")}
            value={path}
            onChange={setPath}
            within={(folder) => joinPath(folder, nameOf(worktree))}
          />
        </Field>
        {isLocked && (
          <Checkbox
            checked={force}
            onCheckedChange={setForce}
            label={t("move.force")}
            help={worktree.lockReason || t("lock.noReason")}
          />
        )}
        <CommandPreview
          command={formatCommand(
            "worktree",
            "move",
            force && "--force",
            force && "--force",
            worktree.path,
            path.trim() || "…",
          )}
        />
      </div>
    </Dialog>
  );
}
