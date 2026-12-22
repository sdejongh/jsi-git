import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ObjectKind } from "@/bindings/ObjectKind";
import {
  Banner,
  Button,
  Dialog,
  ErrorState,
  Field,
  SkeletonRows,
  Textarea,
  useDialogHandle,
} from "@/components";
import { getObjectText } from "@/ipc/plumbing";
import type { RepoId } from "@/ipc/types";
import { fromEditor, toEditor } from "@/stores/drafts";
import { saveObject } from "./actions";

/** Makes an edited copy of an object, which git then reads instead of it. */
export function EditObjectDialog({
  repoId,
  oid,
  kind,
  isReplaced,
}: {
  repoId: RepoId;
  oid: string;
  kind: ObjectKind;
  isReplaced: boolean;
}) {
  const { t } = useTranslation("internals");
  const { open, close } = useDialogHandle();
  const [saved, setSaved] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    getObjectText(repoId, oid).then((content) => {
      setSaved(content);
      setText(toEditor(content));
    }, setError);
  }, [repoId, oid]);
  const isChanged = saved !== null && text !== toEditor(saved);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      size="lg"
      title={t("edit.title", { kind: t(`kind.${kind}`), oid: oid.slice(0, 8) })}
      description={t("edit.help")}
      onSubmit={async () => {
        if (isChanged && (await saveObject(repoId, oid, fromEditor(text, saved), isReplaced))) close();
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!isChanged}>
            {t("edit.submit")}
          </Button>
        </>
      }
    >
      {error ? (
        <ErrorState error={error} />
      ) : saved === null ? (
        <SkeletonRows count={5} />
      ) : (
        <div className="flex flex-col gap-3">
          <Field
            label={t("edit.content")}
            help={kind === "commit" || kind === "tag" ? t("edit.headers") : undefined}
          >
            <Textarea mono rows={14} value={text} onChange={(event) => setText(event.target.value)} />
          </Field>
          {/^gpgsig/m.test(saved) && (
            <Banner tone="warning" className="rounded-control" title={t("edit.signed")} />
          )}
        </div>
      )}
    </Dialog>
  );
}
