import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/Button";
import { CommandPreview, formatCommand } from "@/components/CommandPreview";
import { Dialog } from "@/components/Dialog";
import { Field } from "@/components/Field";
import { Input } from "@/components/Input";
import { useDialogHandle } from "@/components/overlays";
import { Slot } from "@/extensions/targets";
import { normalizeError } from "@/ipc/errors";
import { addRemote } from "@/ipc/remote";
import type { RepoId } from "@/ipc/types";

/** Asks for the address of a server when a branch is published for the first time. Gives the remote. */
export function AddRemoteDialog({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("shell");
  const { open, close } = useDialogHandle<string>();
  const [name, setName] = useState("origin");
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string>();
  const ready = name.trim() !== "" && url.trim() !== "";
  const submit = async () => {
    if (!ready) return;
    try {
      await addRemote(repoId, name.trim(), url.trim());
      close(name.trim());
    } catch (cause) {
      setError(normalizeError(cause).detail);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("addRemote.title")}
      description={t("addRemote.help")}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready}>
            {t("addRemote.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5 compact:gap-3">
        <Slot name="remote.add" repoId={repoId} onAdded={close} />
        <Field label={t("addRemote.url")} help={t("addRemote.urlHelp")} error={error}>
          <Input
            mono
            autoFocus
            placeholder="https://example.org/team/project.git"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
        </Field>
        <Field label={t("addRemote.name")} help={t("addRemote.nameHelp")}>
          <Input mono className="max-w-60" value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
        <CommandPreview command={formatCommand("remote", "add", name || "origin", url || "https://…")} />
      </div>
    </Dialog>
  );
}
