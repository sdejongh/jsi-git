import { GitBranchPlus } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, CommandPreview, Dialog, Field, formatCommand, Input, useDialogHandle } from "@/components";
import { runOperation } from "@/extensions";
import { recoverCommit } from "@/ipc/reflog";
import type { RepoId } from "@/ipc/types";

/** Gives a name to a commit, which brings it back in the history for good. Nothing else changes. */
export function CreateBranchDialog({
  repoId,
  oid,
  subject,
}: {
  repoId: RepoId;
  oid: string;
  subject: string;
}) {
  const { t } = useTranslation("recovery");
  const { open, close } = useDialogHandle();
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [isBusy, setBusy] = useState(false);
  const command = formatCommand("branch", name.trim() || "…", oid.slice(0, 8));
  const create = async () => {
    const branch = name.trim();
    if (!branch || isBusy) return;
    setBusy(true);
    const done = await runOperation({
      repoId,
      title: t("branch.running", { branch }),
      command,
      run: async () => {
        await recoverCommit(repoId, oid, branch);
        return true;
      },
      success: t("branch.done", { branch }),
      undoable: true,
      refresh: ["refs"],
      onError: ({ kind }) => {
        if (kind !== "alreadyExists" && kind !== "invalidInput") return false;
        setProblem(t(kind === "alreadyExists" ? "branch.taken" : "branch.invalid"));
        return true;
      },
    });
    setBusy(false);
    if (done) close();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("branch.title")}
      description={t("branch.help", { sha: oid.slice(0, 8), subject })}
      onSubmit={() => void create()}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button
            type="submit"
            variant="primary"
            icon={GitBranchPlus}
            loading={isBusy}
            disabled={name.trim() === ""}
          >
            {t("branch.confirm")}
          </Button>
        </>
      }
    >
      <Field label={t("branch.name")} error={problem ?? undefined}>
        <Input
          autoFocus
          mono
          value={name}
          placeholder="recovered"
          onChange={(event) => {
            setName(event.target.value);
            setProblem(null);
          }}
        />
      </Field>
      <CommandPreview className="mt-4" command={command} />
    </Dialog>
  );
}
