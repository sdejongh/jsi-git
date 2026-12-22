import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { Field } from "@/components/Field";
import { Input } from "@/components/Input";
import { openDialog, useDialogHandle } from "@/components/overlays";
import { reportError } from "@/extensions/actions";
import { appKey, queryClient } from "@/ipc/queries";
import { createGroup, renameGroup } from "@/ipc/repo";
import type { RepoGroup } from "@/ipc/types";

/** Creates a group, or renames the given one. */
export async function editGroup(group?: RepoGroup): Promise<void> {
  const name = await openDialog<string>(<GroupDialog group={group} />);
  if (!name) return;
  try {
    await (group ? renameGroup(group.id, name) : createGroup(name));
    await queryClient.invalidateQueries({ queryKey: appKey("registry") });
  } catch (error) {
    reportError(error);
  }
}

function GroupDialog({ group }: { group?: RepoGroup }) {
  const { t } = useTranslation("shell");
  const { open, close } = useDialogHandle<string>();
  const [name, setName] = useState(group?.name ?? "");
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      size="sm"
      title={group ? t("sidebar.renameGroup") : t("sidebar.newGroup")}
      onSubmit={() => name.trim() && close(name.trim())}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!name.trim()}>
            {group ? t("sidebar.rename") : t("sidebar.createGroup")}
          </Button>
        </>
      }
    >
      <Field label={t("sidebar.groupName")} help={t("sidebar.groupHelp")}>
        <Input autoFocus value={name} onChange={(event) => setName(event.target.value)} />
      </Field>
    </Dialog>
  );
}
