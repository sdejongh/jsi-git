import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Dialog, Field, Input, useDialogHandle } from "@/components";
import { navigate } from "@/extensions";
import { describeError, normalizeError } from "@/ipc/errors";
import { getCommit } from "@/ipc/history";
import type { RepoId } from "@/ipc/types";
import { showCommit, viewId } from "./store";

/** Jumps to a commit named by a hash, a branch, a tag or any revision. */
export function GoToDialog({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("history");
  const { open, close } = useDialogHandle();
  const [revision, setRevision] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!revision.trim()) return;
    setBusy(true);
    try {
      const { commit } = await getCommit(repoId, revision.trim());
      navigate(viewId, {}, repoId);
      showCommit(repoId, commit.oid);
      close();
    } catch (cause) {
      const failed = normalizeError(cause);
      setError(failed.detail || describeError(failed).title);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("goTo.title")}
      size="sm"
      onSubmit={() => void submit()}
      footer={
        <>
          <Button onClick={() => close()}>{t("goTo.cancel")}</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!revision.trim()}>
            {t("goTo.go")}
          </Button>
        </>
      }
    >
      <Field label={t("goTo.field")} help={t("goTo.help")} error={error}>
        <Input
          mono
          value={revision}
          onChange={(event) => {
            setRevision(event.target.value);
            setError(null);
          }}
        />
      </Field>
    </Dialog>
  );
}
