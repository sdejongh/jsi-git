import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Submodule } from "@/bindings/Submodule";
import { Button, Dialog, Field, Input, PathInput, useDialogHandle } from "@/components";
import { nameProblem, suggestName } from "@/components/refs";
import type { RepoId } from "@/ipc/types";
import { configure } from "./actions";

/** The address and the branch that `.gitmodules` keeps for everyone. */
export function SettingsDialog({ repoId, submodule }: { repoId: RepoId; submodule: Submodule }) {
  const { t } = useTranslation("submodules");
  const { open, close } = useDialogHandle();
  const [url, setUrl] = useState(submodule.url ?? "");
  const [branch, setBranch] = useState(submodule.branch ?? "");
  // "." follows the branch of the project, and is not the name of a branch.
  const isWrong = branch !== "" && branch !== submodule.branch && nameProblem(branch, []) !== null;
  const isSame = url.trim() === submodule.url && branch === (submodule.branch ?? "");
  const ready = url.trim() !== "" && !isWrong && !isSame;
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("settings.title", { path: submodule.path })}
      description={t("settings.help")}
      onSubmit={() => {
        if (!ready) return;
        close();
        void configure(repoId, submodule, { url: url.trim(), branch: branch || null });
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {t("settings.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field label={t("url")} help={t("settings.urlHelp")} required>
          <PathInput kind="folder" title={t("add.choose")} value={url} onChange={setUrl} />
        </Field>
        <Field
          label={t("branch")}
          help={t("branchHelp")}
          error={isWrong ? t("branches:create.problem.invalid") : undefined}
          optional
        >
          <Input mono value={branch} onChange={({ target }) => setBranch(suggestName(target.value))} />
        </Field>
      </div>
    </Dialog>
  );
}
