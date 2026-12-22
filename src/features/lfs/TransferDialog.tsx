import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { LfsTransferOptions } from "@/bindings/LfsTransferOptions";
import { Button, CommandPreview, Dialog, Field, RadioList, Select, useDialogHandle } from "@/components";
import { useBranches } from "@/ipc/branch";
import type { RepoId } from "@/ipc/types";
import { transfer, transferCommand } from "./actions";

/** Downloads or uploads more than the files of the current branch. */
export function TransferDialog({
  repoId,
  direction,
  remote,
}: {
  repoId: RepoId;
  direction: "fetch" | "push";
  remote: string | null;
}) {
  const { t } = useTranslation("lfs");
  const { open, close } = useDialogHandle();
  const branches = (useBranches(repoId).data ?? []).filter((branch) => branch.remote === null);
  const [what, setWhat] = useState<"current" | "branch" | "all">(direction === "fetch" ? "all" : "current");
  const [chosen, setBranch] = useState<string | null>(null);
  const branch = chosen ?? branches[0]?.name ?? "";
  // The one that git-lfs would take by itself, named so that the command says it.
  const [followed] = branches.find(({ current }) => current)?.upstream?.split("/") ?? [];
  const from = remote ?? followed;
  const options: LfsTransferOptions = {
    ...(from && { remote: from }),
    ...(what === "all" && { all: true }),
    ...(what === "branch" && { branch }),
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t(`${direction}.title`)}
      description={t(`${direction}.help`)}
      onSubmit={() => {
        close();
        void transfer(repoId, direction, options);
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary">
            {t(`${direction}.submit`)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <RadioList
          label={t("transfer.what")}
          value={what}
          onValueChange={setWhat}
          options={(["current", "branch", "all"] as const).map((value) => ({
            value,
            label: t(`transfer.${value}`),
            disabled: value === "branch" && branches.length === 0,
          }))}
        />
        {what === "branch" && (
          <Field label={t("transfer.which")} inline>
            <Select
              className="w-72"
              value={branch}
              onValueChange={setBranch}
              options={branches.map(({ name }) => ({ value: name, label: name }))}
            />
          </Field>
        )}
        <CommandPreview command={transferCommand(direction, options)} />
      </div>
    </Dialog>
  );
}
