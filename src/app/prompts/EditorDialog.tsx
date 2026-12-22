import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { EditorRequest } from "@/bindings/EditorRequest";
import { Button } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { Field } from "@/components/Field";
import { Textarea } from "@/components/Input";
import { replyToEditor } from "@/ipc/prompt";
import { Origin } from "./PromptHost";

/** A file that git opens for the user to write: a message, a note, a todo list. */
export function EditorDialog({
  request,
  settle,
}: {
  request: EditorRequest;
  settle: (reply: Promise<void>) => Promise<void>;
}) {
  const { t } = useTranslation("prompts");
  const [content, setContent] = useState(request.content);
  const { file, fileName } = request;
  const cancel = () => void settle(replyToEditor(request.id, null));
  const submit = () => void settle(replyToEditor(request.id, content));
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && cancel()}
      size="lg"
      title={t(`editor.${file}.title`)}
      description={t(`editor.${file}.help`)}
      onSubmit={submit}
      footer={
        <>
          <Button onClick={cancel}>{t("editor.cancel")}</Button>
          <Button type="submit" variant="primary">
            {t(`editor.${file}.submit`)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field label={<code>{fileName}</code>} help={t("editor.comments")}>
          <Textarea
            mono
            autoFocus
            rows={14}
            value={content}
            onChange={(event) => setContent(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) submit();
            }}
          />
        </Field>
        <Origin opId={request.opId} repoId={request.repoId} />
      </div>
    </Dialog>
  );
}
