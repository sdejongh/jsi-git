import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, CommandPreview, Dialog, Field, formatCommand, Input, useDialogHandle } from "@/components";
import { nameProblem, suggestName } from "@/components/refs";
import { useBranches } from "@/ipc/branch";
import type { RepoId, StashEntry } from "@/ipc/types";
import { branch, stashName } from "./actions";

/** A stash that no longer applies always does where it was made. */
export function BranchFromStashDialog({ repoId, stash }: { repoId: RepoId; stash: StashEntry }) {
  const { t } = useTranslation("stash");
  const { open, close } = useDialogHandle();
  const branches = useBranches(repoId).data ?? [];
  const [name, setName] = useState("");
  const taken = branches.filter((item) => item.remote === null).map((item) => item.name);
  const problem = name === "" ? null : nameProblem(name, taken);
  const ready = name !== "" && problem === null;
  const submit = () => {
    if (!ready) return;
    close();
    void branch(repoId, stash, name);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      size="sm"
      title={t("branch.title")}
      description={t("branch.help", { base: stash.base.slice(0, 8) })}
      onSubmit={submit}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {t("branch.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field
          label={t("branch.name")}
          error={problem === null ? undefined : t(problem === "invalid" ? "branch.invalid" : "branch.taken")}
        >
          <Input mono autoFocus value={name} onChange={({ target }) => setName(suggestName(target.value))} />
        </Field>
        <CommandPreview command={formatCommand("stash", "branch", name || "…", stashName(stash))} />
      </div>
    </Dialog>
  );
}
