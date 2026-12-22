import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ConflictedFile } from "@/bindings/ConflictedFile";
import type { ContinueOptions } from "@/bindings/ContinueOptions";
import type { RebaseState } from "@/bindings/RebaseState";
import {
  Button,
  Checkbox,
  Dialog,
  ErrorState,
  Field,
  FilePath,
  SkeletonRows,
  Textarea,
  useDialogHandle,
} from "@/components";
import { navigate } from "@/extensions";
import { getPreparedMessage } from "@/ipc/conflict";
import { useRepoQuery } from "@/ipc/queries";
import type { RepoId } from "@/ipc/types";
import { selectFile, viewId } from "../actions";
import { displayPath } from "../model/paths";

const shown = 8;

/** Why the operation cannot go on yet: the files to resolve, one click away. */
export function BlockedDialog({ repoId, files }: { repoId: RepoId; files: readonly ConflictedFile[] }) {
  const { t } = useTranslation("conflicts");
  const { open, close } = useDialogHandle();
  const show = (path: string) => {
    selectFile(repoId, path);
    navigate(viewId, {}, repoId);
    close();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("blocked.title", { count: files.length })}
      description={t("blocked.help")}
      footer={
        <>
          <Button onClick={() => close()}>{t("blocked.close")}</Button>
          <Button variant="primary" onClick={() => show(files[0]?.path ?? "")}>
            {t("resolve")}
          </Button>
        </>
      }
    >
      <ul className="divide-y divide-line rounded-control border border-line">
        {files.slice(0, shown).map((file) => (
          <li key={file.path}>
            <button
              type="button"
              className="flex w-full px-3 py-2 text-left hover:bg-hover compact:py-1"
              onClick={() => show(file.path)}
            >
              <FilePath path={displayPath(file.path)} className="flex-1" />
            </button>
          </li>
        ))}
      </ul>
      {files.length > shown && (
        <p className="mt-2 text-muted text-sm">{t("blocked.more", { count: files.length - shown })}</p>
      )}
    </Dialog>
  );
}

/** The commit being applied changes nothing here. */
export function EmptyCommitDialog({ canSkip, canKeep }: { canSkip: boolean; canKeep: boolean }) {
  const { t } = useTranslation("conflicts");
  const { open, close } = useDialogHandle<"skip" | "keep">();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("emptyCommit.title")}
      description={t("emptyCommit.help")}
      footer={
        <>
          {canKeep && <Button onClick={() => close("keep")}>{t("emptyCommit.keep")}</Button>}
          {canSkip && (
            <Button variant="primary" autoFocus onClick={() => close("skip")}>
              {t("emptyCommit.skip")}
            </Button>
          )}
        </>
      }
    />
  );
}

/** Continues with another message, or without hooks. Resolves with undefined when cancelled. */
export function ContinueDialog({ repoId, rebase }: { repoId: RepoId; rebase: RebaseState | null }) {
  const { t } = useTranslation("conflicts");
  const { open, close } = useDialogHandle<ContinueOptions>();
  const { data, error, isPending } = useRepoQuery(
    repoId,
    "operation",
    ["prepared-message"],
    () => getPreparedMessage(repoId),
    { enabled: rebase === null },
  );
  const proposed = rebase ? (rebase.message ?? "") : (data?.message ?? "");
  const [edited, setEdited] = useState<string | null>(null);
  const [noVerify, setNoVerify] = useState(false);
  const message = edited ?? proposed;
  // Some steps have no message of their own: a later one decides.
  const canEdit = rebase === null || rebase.message !== null;
  const submit = () => {
    if (canEdit && message.trim() === "") return;
    close({ ...(edited !== null && edited !== proposed ? { message: edited } : {}), noVerify });
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("message.title")}
      description={t(canEdit ? "message.help" : "message.later")}
      onSubmit={submit}
      footer={
        <>
          <Button onClick={() => close()}>{t("message.cancel")}</Button>
          <Button type="submit" variant="primary" disabled={canEdit && message.trim() === ""}>
            {t("continue")}
          </Button>
        </>
      }
    >
      {error ? (
        <ErrorState error={error} />
      ) : rebase === null && isPending ? (
        <SkeletonRows count={3} />
      ) : (
        canEdit && (
          <Field label={t("message.label")}>
            <Textarea rows={6} value={message} onChange={(event) => setEdited(event.target.value)} />
          </Field>
        )
      )}
      <Checkbox
        className="mt-4"
        checked={noVerify}
        onCheckedChange={setNoVerify}
        label={t("message.noVerify")}
        help={t("message.noVerifyHelp")}
      />
    </Dialog>
  );
}
