import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  CommandPreview,
  Dialog,
  Field,
  formatCommand,
  isAbsolutePath,
  PathInput,
  RadioList,
  useDialogHandle,
} from "@/components";
import type { RepoId } from "@/ipc/types";
import { repair } from "./actions";

/** Joins again the main folder and its worktrees after one of them was moved without git. */
export function RepairDialog({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("worktrees");
  const { open, close } = useDialogHandle();
  const [what, setWhat] = useState<"worktree" | "main">("worktree");
  const [path, setPath] = useState("");
  const isMain = what === "main";
  const ready = isMain || isAbsolutePath(path);
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("repair.title")}
      description={t("repair.help")}
      onSubmit={() => {
        if (!ready) return;
        close();
        void repair(repoId, isMain ? null : path.trim());
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {t("repair.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <RadioList
          label={t("repair.what")}
          value={what}
          onValueChange={setWhat}
          options={[
            { value: "worktree", label: t("repair.worktree") },
            { value: "main", label: t("repair.main"), help: t("repair.mainHelp") },
          ]}
        />
        {!isMain && (
          <Field label={t("repair.path")} help={t("repair.pathHelp")} required>
            <PathInput kind="folder" title={t("repair.path")} value={path} onChange={setPath} />
          </Field>
        )}
        <CommandPreview command={formatCommand("worktree", "repair", !isMain && (path.trim() || "…"))} />
      </div>
    </Dialog>
  );
}
