import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Banner,
  Button,
  CommandPreview,
  Dialog,
  Field,
  Select,
  Textarea,
  useDialogHandle,
} from "@/components";
import type { Draft } from "@/sequencer/draft";
import { subjectOf } from "@/sequencer/plan";
import { rebaseCommand } from "@/sequencer/run";

export interface MessageDialogProps {
  title: string;
  initial: string;
  /** Messages to start from instead. */
  alternatives?: readonly string[];
  confirmLabel: string;
  /** Commits to replace that a server already has. */
  published: number;
  note?: string;
  draft: Draft;
  /** Commits after it, applied again. */
  followers: number;
}

/** The message of a commit that will be written again. Resolves with it. */
export function MessageDialog(props: MessageDialogProps) {
  const { title, initial, alternatives = [], confirmLabel, published, note, draft, followers } = props;
  const { t } = useTranslation("rewrite-commits");
  const { open, close } = useDialogHandle<string>();
  const [message, setMessage] = useState(initial);
  const isEmpty = message.trim() === "";
  const all = [initial, ...alternatives];
  const chosen = all.indexOf(message);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={title}
      description={followers > 0 ? t("behind", { count: followers }) : t("alone")}
      onSubmit={() => !isEmpty && close(message)}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary" disabled={isEmpty}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {published > 0 && (
          <Banner
            tone="warning"
            className="rounded-control"
            title={t("sequencer:published.title", { count: published })}
          >
            {t("sequencer:published.help", { count: published })}
          </Banner>
        )}
        {note && <p className="text-pretty text-muted">{note}</p>}
        <Field
          label={t("sequencer:message.label")}
          help={t("sequencer:message.help")}
          error={isEmpty ? t("sequencer:message.empty") : undefined}
        >
          <Textarea
            rows={Math.min(14, Math.max(6, message.split("\n").length + 1))}
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !isEmpty) close(message);
            }}
          />
        </Field>
        {alternatives.length > 1 && (
          <Field label={t("startFrom")} inline>
            <Select
              className="w-72"
              value={chosen === -1 ? undefined : String(chosen)}
              placeholder={t("ownMessage")}
              onValueChange={(index) => setMessage(all[Number(index)] ?? "")}
              options={all.map((text, i) => ({
                value: String(i),
                label: i === 0 ? t("allMessages") : t("onlyMessage", { subject: subjectOf(text) }),
              }))}
            />
          </Field>
        )}
        <CommandPreview command={rebaseCommand(draft.target, draft.options, true)} />
      </div>
    </Dialog>
  );
}
