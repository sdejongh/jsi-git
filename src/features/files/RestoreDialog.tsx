import { useTranslation } from "react-i18next";
import type { RepoPath } from "@/bindings/RepoPath";
import { Button, CommandPreview, Dialog, displayPath, formatCommand, useDialogHandle } from "@/components";
import { revisionName } from "@/components/code";
import { runOperation } from "@/extensions";
import { restoreFiles } from "@/ipc/files";
import type { RepoId } from "@/ipc/types";

export function RestoreDialog({
  repoId,
  revision,
  path,
}: {
  repoId: RepoId;
  revision: string;
  path: RepoPath;
}) {
  const { t } = useTranslation("files");
  const { open, close } = useDialogHandle();
  const command = formatCommand("restore", `--source=${revision}`, "--worktree", "--", displayPath(path));
  const values = { path: displayPath(path), revision: revisionName(revision) };
  const restore = () => {
    close();
    void runOperation({
      repoId,
      title: t("restore.running", values),
      command,
      run: (opId) => restoreFiles(repoId, [path], revision, opId),
      success: t("restore.done", values),
      undoable: true,
    });
  };
  return (
    <Dialog
      open={open}
      onOpenChange={() => close()}
      title={t("restore.title")}
      description={t("restore.description", values)}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button variant="primary" onClick={restore}>
            {t("restore.confirm")}
          </Button>
        </>
      }
    >
      <CommandPreview command={command} />
    </Dialog>
  );
}
