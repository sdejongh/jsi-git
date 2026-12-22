import i18n from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { Field } from "@/components/Field";
import { Input } from "@/components/Input";
import { openDialog, useDialogHandle } from "@/components/overlays";
import { guard } from "@/extensions/actions";
import { createGroup, renameGroup, renameRepository } from "@/ipc/repo";
import type { RepoGroup, Repository } from "@/ipc/types";

/** Creates a group, or renames the given one. */
export async function editGroup(group?: RepoGroup): Promise<void> {
  const name = await openDialog<string>(
    <NameDialog
      name={group?.name ?? ""}
      title={i18n.t(group ? "shell:sidebar.renameGroup" : "shell:sidebar.newGroup")}
      help={i18n.t("shell:sidebar.groupHelp")}
      submitLabel={i18n.t(group ? "shell:sidebar.rename" : "shell:sidebar.createGroup")}
    />,
  );
  if (name) await guard(null, () => (group ? renameGroup(group.id, name) : createGroup(name)));
}

/** Changes the name shown in the list. An empty one goes back to the name of the folder. */
export async function renameInList(repo: Repository): Promise<void> {
  const name = await openDialog<string>(
    <NameDialog
      name={repo.name}
      title={i18n.t("shell:sidebar.renameRepository")}
      help={i18n.t("shell:sidebar.renameHelp")}
      submitLabel={i18n.t("shell:sidebar.rename")}
      canBeEmpty
    />,
  );
  if (name !== undefined) await guard(repo.id, () => renameRepository(repo.id, name || null));
}

interface NameDialogProps {
  name: string;
  title: string;
  help: string;
  submitLabel: string;
  canBeEmpty?: boolean;
}

function NameDialog({ name: initial, title, help, submitLabel, canBeEmpty }: NameDialogProps) {
  const { t } = useTranslation("shell");
  const { open, close } = useDialogHandle<string>();
  const [name, setName] = useState(initial);
  const ready = canBeEmpty || name.trim() !== "";
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      size="sm"
      title={title}
      onSubmit={() => ready && close(name.trim())}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <Field label={t("sidebar.groupName")} help={help}>
        <Input autoFocus value={name} onChange={(event) => setName(event.target.value)} />
      </Field>
    </Dialog>
  );
}
