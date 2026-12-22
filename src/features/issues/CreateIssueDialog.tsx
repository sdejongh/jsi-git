import { Pencil } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button, Dialog, Field, IconButton, Input, useDialogHandle } from "@/components";
import {
  type Hosted,
  LabelPicker,
  MarkdownInput,
  PeoplePicker,
  Property,
  runOnPlatform,
  useDraft,
  useHosting,
  WithHosting,
} from "@/components/forge";
import { navigate } from "@/extensions";
import { createIssue } from "@/ipc/forge";
import type { RepoId } from "@/ipc/types";

/** Gives the number of the new issue. */
export function CreateIssueDialog({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("issues");
  const { open, close } = useDialogHandle<number>();
  const hosting = useHosting(repoId);
  if (hosting.type === "ready") return <Form hosted={hosting.hosted} />;
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()} title={t("create.title")}>
      <WithHosting repoId={repoId} what={t("what")}>
        {() => null}
      </WithHosting>
    </Dialog>
  );
}

function Form({ hosted }: { hosted: Hosted }) {
  const { t } = useTranslation("issues");
  const { open, close } = useDialogHandle<number>();
  const { accountId, account, repo, repoId } = hosted;
  const key = `${accountId}/${repo.owner}/${repo.name}/new-issue`;
  const [title, setTitle] = useDraft(`${key}/title`);
  const [body, setBody] = useDraft(key);
  const [labels, setLabels] = useState<string[]>([]);
  const [assignees, setAssignees] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const ready = title.trim() !== "" && !busy;
  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    const issue = await runOnPlatform({
      place: hosted,
      title: t("create.running"),
      run: () => createIssue(hosted, { title: title.trim(), body, labels, assignees }),
      success: ({ number }) => t("create.done", { number }),
      reads: [["issues"]],
    });
    setBusy(false);
    // Otherwise the dialog stays, with what was typed.
    if (!issue) return;
    setTitle("");
    setBody("");
    close(issue.number);
    navigate("issues", { number: issue.number }, repoId);
  };
  const none = <span className="text-subtle">{t("forge:none")}</span>;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t("create.title")}
      description={t("create.help", { name: `${repo.owner}/${repo.name}` })}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button onClick={() => close()}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready} loading={busy}>
            {t("create.submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 compact:gap-3">
        <Field label={t("create.name")} required>
          <Input value={title} onChange={(event) => setTitle(event.target.value)} />
        </Field>
        <Field label={t("create.body")} help={t("create.bodyHelp")} optional>
          <MarkdownInput
            value={body}
            onChange={setBody}
            base={`${account.webUrl}/${repo.owner}/${repo.name}`}
            label={t("create.body")}
            rows={7}
            onSubmit={() => void submit()}
          />
        </Field>
        <div>
          <Property
            name={t("forge:labels.title")}
            action={
              <LabelPicker
                hosted={hosted}
                chosen={labels}
                onChange={setLabels}
                trigger={
                  <IconButton icon={Pencil} size="sm" label={t("forge:labels.edit")} tooltip={false} />
                }
              />
            }
          >
            {labels.length === 0 ? none : labels.map((label) => <Badge key={label}>{label}</Badge>)}
          </Property>
          <Property
            name={t("forge:assignees.title")}
            action={
              <PeoplePicker
                hosted={hosted}
                chosen={assignees}
                onChange={setAssignees}
                trigger={
                  <IconButton icon={Pencil} size="sm" label={t("forge:assignees.edit")} tooltip={false} />
                }
              />
            }
          >
            {assignees.length === 0 ? none : assignees.join(", ")}
          </Property>
        </div>
      </div>
    </Dialog>
  );
}
