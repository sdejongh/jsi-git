import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Checkbox, Dialog, Field, useDialogHandle } from "@/components";
import { RefPicker, toRevision, useRefs } from "@/components/refs";
import { reportError } from "@/extensions";
import { getNote } from "@/ipc/notes";
import type { RepoId } from "@/ipc/types";
import { copyNoteTo } from "./actions";

/** Gives the same note to another commit. */
export function CopyDialog({
  repoId,
  namespace,
  object,
}: {
  repoId: RepoId;
  namespace: string;
  object: string;
}) {
  const { t } = useTranslation("notes");
  const { open, close } = useDialogHandle();
  const refs = useRefs(repoId);
  const [value, setValue] = useState("");
  const [isTaken, setTaken] = useState(false);
  const [replaces, setReplaces] = useState(false);
  const target = value.trim();
  const save = async () => {
    if (!target) return;
    const revision = toRevision(refs, target);
    try {
      if (!replaces && (await getNote(repoId, namespace, revision)) !== null) return setTaken(true);
    } catch (error) {
      return reportError(error, repoId);
    }
    if (await copyNoteTo(repoId, namespace, object, revision, replaces)) close();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("copy.title")}
      onSubmit={() => void save()}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!target || (isTaken && !replaces)}>
            {t("copy.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label={t("copy.target")} help={t("copy.targetHelp")} error={isTaken && t("copy.taken")}>
          <RefPicker
            repoId={repoId}
            value={value}
            onChange={(next) => {
              setValue(next);
              setTaken(false);
              setReplaces(false);
            }}
          />
        </Field>
        {isTaken && <Checkbox checked={replaces} onCheckedChange={setReplaces} label={t("copy.replace")} />}
      </div>
    </Dialog>
  );
}
