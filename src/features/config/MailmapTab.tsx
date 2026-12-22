import { Plus, UserSearch } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  Dialog,
  ErrorState,
  Explain,
  Field,
  Input,
  openDialog,
  SkeletonRows,
  TextFileEditor,
  useDialogHandle,
} from "@/components";
import { reportError, runOperation } from "@/extensions";
import { checkMailmap, useMailmap, writeMailmap } from "@/ipc/config";
import type { RepoId } from "@/ipc/types";
import { useDraft } from "@/stores/drafts";
import { appendLine } from "./attributes";

/** Which names and addresses are the same person, for the lists of authors. */
export function MailmapTab({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("config");
  const { data, error, refetch } = useMailmap(repoId);
  const draftKey = `mailmap:${repoId}`;
  const draft = useDraft(draftKey, data ?? "");
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (data === undefined) return <SkeletonRows />;
  return (
    <div className="flex h-full flex-col">
      <p className="shrink-0 border-line border-b px-pad py-2.5 text-pretty text-muted text-sm compact:py-1.5">
        {t("mailmap.where")}
      </p>
      <Explain className="mx-pad my-3">{t("mailmap.help")}</Explain>
      <TextFileEditor
        draftKey={draftKey}
        saved={data}
        label={t("mailmap.editor")}
        onSave={async (text) => {
          const isDone = await runOperation({
            repoId,
            title: t("saving"),
            run: async () => {
              await writeMailmap(repoId, text);
              return true;
            },
            success: t("mailmap.saved"),
            undoable: true,
            refresh: ["status", "refs"],
          });
          return isDone === true;
        }}
      >
        <Button
          size="sm"
          icon={UserSearch}
          onClick={() => void openDialog(<CheckDialog repoId={repoId} isChanged={draft.isChanged} />)}
        >
          {t("mailmap.check")}
        </Button>
        <Button
          size="sm"
          icon={Plus}
          onClick={async () => {
            const line = await openDialog<string>(<PersonDialog />);
            if (line) draft.change(appendLine(draft.text, line));
          }}
        >
          {t("mailmap.add")}
        </Button>
      </TextFileEditor>
    </div>
  );
}

const clean = (text: string) => text.replace(/[<>\n]/g, "").trim();

function PersonDialog() {
  const { t } = useTranslation("config");
  const { open, close } = useDialogHandle<string>();
  const [person, setPerson] = useState({ name: "", email: "", oldName: "", oldEmail: "" });
  const [isChecked, setChecked] = useState(false);
  const name = clean(person.name);
  const email = clean(person.email);
  const oldName = clean(person.oldName);
  const oldEmail = clean(person.oldEmail);
  const field = (key: keyof typeof person, options: { optional?: boolean; error?: boolean } = {}) => (
    <Field
      label={t(`mailmap.${key}`)}
      optional={options.optional}
      error={isChecked && options.error && t("required")}
    >
      <Input value={person[key]} onChange={(event) => setPerson({ ...person, [key]: event.target.value })} />
    </Field>
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("mailmap.add")}
      description={t("mailmap.addHelp")}
      onSubmit={() => {
        setChecked(true);
        if (!name || !email || !oldEmail) return;
        close(`${name} <${email}> ${oldName ? `${oldName} ` : ""}<${oldEmail}>`);
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("cancel")}</Button>
          <Button type="submit" variant="primary">
            {t("attributes.insert")}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-2 items-start gap-4 compact:gap-3">
        {field("oldEmail", { error: !oldEmail })}
        {field("oldName", { optional: true })}
        {field("email", { error: !email })}
        {field("name", { error: !name })}
      </div>
    </Dialog>
  );
}

function CheckDialog({ repoId, isChanged }: { repoId: RepoId; isChanged: boolean }) {
  const { t } = useTranslation("config");
  const { open, close } = useDialogHandle();
  const [contact, setContact] = useState("");
  const [answer, setAnswer] = useState<string | null>(null);
  const isContact = /<[^<>]+>\s*$/.test(contact);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("mailmap.check")}
      description={isChanged ? t("mailmap.checkSaved") : undefined}
      onSubmit={() => {
        if (isContact) {
          checkMailmap(repoId, [contact.trim()]).then(([found]) => setAnswer(found ?? null), reportError);
        }
      }}
      footer={
        <>
          <Button onClick={() => close()}>{t("close")}</Button>
          <Button type="submit" variant="primary" disabled={!isContact}>
            {t("mailmap.search")}
          </Button>
        </>
      }
    >
      <Field label={t("mailmap.contact")} help={t("mailmap.contactHelp")}>
        <Input
          value={contact}
          placeholder="Robin <robin@example.org>"
          onChange={(event) => {
            setContact(event.target.value);
            setAnswer(null);
          }}
        />
      </Field>
      <p className="mt-4 min-h-6 select-text" role="status">
        {answer !== null && (
          <>
            {t(answer === contact.trim() ? "mailmap.same" : "mailmap.known")} <strong>{answer}</strong>
          </>
        )}
      </p>
    </Dialog>
  );
}
