import i18n from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { RepoPath } from "@/bindings/RepoPath";
import {
  Button,
  Checkbox,
  Dialog,
  Explain,
  Field,
  formatCommand,
  Input,
  useDialogHandle,
} from "@/components";
import { runOperation } from "@/extensions";
import { isErrorKind } from "@/ipc/errorKind";
import { renameFile } from "@/ipc/file";
import type { RepoId } from "@/ipc/types";

/** A path inside the repository, as git accepts it. */
export function isValidPath(path: string): boolean {
  const parts = path.split("/");
  return (
    path.trim() !== "" &&
    !/^[A-Za-z]:|\\/.test(path) &&
    parts.every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git")
  );
}

/** Renames or moves a tracked file, so that git follows it. */
export function RenameDialog({ repoId, path }: { repoId: RepoId; path: RepoPath }) {
  const { t } = useTranslation("changes");
  const { open, close } = useDialogHandle();
  const [to, setTo] = useState(path);
  const [exists, setExists] = useState(false);
  const [replaces, setReplaces] = useState(false);
  const [busy, setBusy] = useState(false);
  const isValid = isValidPath(to) && to !== path;

  const submit = async () => {
    if (!isValid || busy) return;
    setBusy(true);
    const done = await runOperation({
      repoId,
      title: i18n.t("changes:run.renaming", { name: path }),
      command: formatCommand("mv", replaces && "--force", "--", path, to),
      run: async () => {
        await renameFile(repoId, path, to, replaces);
        return true;
      },
      success: i18n.t("changes:run.renamed", { name: to }),
      undoable: true,
      onError: (error) => {
        const isTaken = isErrorKind(error, "alreadyExists");
        if (isTaken) setExists(true);
        return isTaken;
      },
    });
    setBusy(false);
    if (done) close();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("rename.title")}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!isValid || (exists && !replaces)} loading={busy}>
            {t("rename.action")}
          </Button>
        </>
      }
    >
      <Explain className="mb-4">{t("rename.guidance")}</Explain>
      <Field
        label={t("rename.path")}
        help={t("rename.help")}
        error={
          exists && !replaces
            ? t("rename.exists")
            : to !== path && !isValidPath(to)
              ? t("rename.invalid")
              : undefined
        }
      >
        <Input
          mono
          value={to}
          onChange={(event) => {
            setTo(event.target.value);
            setExists(false);
            setReplaces(false);
          }}
          onFocus={({ currentTarget }) => {
            // The name without its extension, which is what usually changes.
            const start = path.lastIndexOf("/") + 1;
            const dot = path.lastIndexOf(".");
            currentTarget.setSelectionRange(start, dot > start ? dot : path.length);
          }}
        />
      </Field>
      {exists && (
        <Checkbox
          className="mt-4"
          checked={replaces}
          onCheckedChange={setReplaces}
          label={t("rename.replace")}
          help={t("rename.replaceHelp")}
        />
      )}
    </Dialog>
  );
}
