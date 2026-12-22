import { FileDown, Inbox, MailSearch, Send } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { EmailPreview } from "@/bindings/EmailPreview";
import type { EmailRequest } from "@/bindings/EmailRequest";
import {
  Banner,
  Button,
  Checkbox,
  CommandPreview,
  confirmDestructive,
  Dialog,
  Disclosure,
  EmptyState,
  Field,
  formatCommand,
  Input,
  openDialog,
  useDialogHandle,
} from "@/components";
import { navigate, runOperation } from "@/extensions";
import { previewEmail, sendEmail, sendToDrafts } from "@/ipc/patch";
import type { Repository } from "@/ipc/types";
import { explainVersion } from "@/sequencer/version";
import { Form } from "./Form";
import { looksLikeAddress, splitAddresses } from "./patch";
import { useExports } from "./store";

const nameOf = (path: string) => path.split(/[\\/]/).at(-1) ?? path;
const noFiles: string[] = [];

/** Mail cannot be taken back: a dry run says exactly who would receive what, and only then can it be sent. */
export function SendTab({ repo }: { repo: Repository }) {
  const { t } = useTranslation("patches");
  const files = useExports((state) => state.files[repo.id] ?? noFiles);
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [bcc, setBcc] = useState("");
  const [from, setFrom] = useState("");
  const [inReplyTo, setInReplyTo] = useState("");
  if (files.length === 0) {
    return (
      <EmptyState
        icon={Send}
        title={t("send.none")}
        description={t("send.noneHelp")}
        actions={
          <Button
            variant="primary"
            icon={FileDown}
            onClick={() => navigate("patches", { tab: "export" }, repo.id)}
          >
            {t("send.prepare")}
          </Button>
        }
      />
    );
  }
  const patches = files.filter((path) => !excluded.has(path));
  const lists = { to: splitAddresses(to), cc: splitAddresses(cc), bcc: splitAddresses(bcc) };
  const all = [...lists.to, ...lists.cc, ...lists.bcc];
  const errorOf = (addresses: readonly string[]) => {
    const wrong = addresses.find((address) => !looksLikeAddress(address));
    return wrong && t("send.wrong", { address: wrong });
  };
  const isReady = patches.length > 0 && all.length > 0 && !errorOf(all);
  const request: EmailRequest = {
    patches,
    ...lists,
    ...(from.trim() && { from: from.trim() }),
    ...(inReplyTo.trim() && { inReplyTo: inReplyTo.trim() }),
  };
  const commandWith = (dryRun: boolean) =>
    formatCommand(
      "send-email",
      dryRun && "--dry-run",
      ...lists.to.map((address) => `--to=${address}`),
      ...lists.cc.map((address) => `--cc=${address}`),
      ...lists.bcc.map((address) => `--bcc=${address}`),
      ...patches.map(nameOf),
    );
  const send = async () => {
    if (!isReady) return;
    const preview = await runOperation({
      repoId: repo.id,
      title: t("send.previewing"),
      command: commandWith(true),
      run: (opId) => previewEmail(repo.id, request, opId),
      refresh: [],
      onError: explainVersion,
    });
    if (!preview) return;
    const isSure = await openDialog<boolean>(
      <ConfirmDialog preview={preview} count={patches.length} command={commandWith(false)} />,
    );
    if (!isSure) return;
    await runOperation({
      repoId: repo.id,
      title: t("send.running", { count: patches.length }),
      command: commandWith(false),
      run: (opId) => sendEmail(repo.id, request, preview.confirmation, true, opId),
      success: t("send.done", { count: patches.length }),
      refresh: [],
    });
  };
  const upload = async () => {
    const command = formatCommand("imap-send");
    const isSure = await confirmDestructive({
      title: t("drafts.title"),
      description: t("drafts.help"),
      losses: patches.map((path) => ({ key: path, label: nameOf(path) })),
      lossesTitle: t("drafts.list", { count: patches.length }),
      confirmLabel: t("drafts.confirm", { count: patches.length }),
      command,
    });
    if (!isSure) return;
    await runOperation({
      repoId: repo.id,
      title: t("drafts.running"),
      command,
      run: (opId) => sendToDrafts(repo.id, patches, true, opId),
      success: t("drafts.done", { count: patches.length }),
      refresh: [],
      onError: explainVersion,
    });
  };
  const address = (key: "to" | "cc" | "bcc", value: string, onChange: (value: string) => void) => (
    <Field
      label={t(`send.${key}`)}
      help={key === "to" ? t("send.addressHelp") : undefined}
      error={errorOf(lists[key])}
      optional={key !== "to"}
    >
      <Input value={value} onChange={(event) => onChange(event.target.value)} />
    </Field>
  );
  return (
    <Form
      help={t("send.help")}
      onSubmit={() => void send()}
      footer={
        <>
          <Button type="submit" variant="primary" icon={MailSearch} disabled={!isReady}>
            {t("send.preview")}
          </Button>
          <span className="text-muted text-sm">{t("send.previewHelp")}</span>
        </>
      }
    >
      <fieldset>
        <legend className="mb-2 font-medium">{t("send.patches", { count: patches.length })}</legend>
        <div className="flex max-h-44 flex-col gap-1.5 overflow-y-auto rounded-control border border-line px-3 py-2">
          {files.map((path) => (
            <Checkbox
              key={path}
              checked={!excluded.has(path)}
              onCheckedChange={(checked) => {
                const next = new Set(excluded);
                if (checked) next.delete(path);
                else next.add(path);
                setExcluded(next);
              }}
              label={<code className="text-sm">{nameOf(path)}</code>}
            />
          ))}
        </div>
      </fieldset>
      {address("to", to, setTo)}
      {address("cc", cc, setCc)}
      <Disclosure>
        {address("bcc", bcc, setBcc)}
        <Field label={t("send.from")} help={t("send.fromHelp")} optional>
          <Input value={from} onChange={(event) => setFrom(event.target.value)} />
        </Field>
        <Field label={t("export.inReplyTo")} help={t("export.inReplyToHelp")} optional>
          <Input mono value={inReplyTo} onChange={(event) => setInReplyTo(event.target.value)} />
        </Field>
        <div>
          <Button size="sm" icon={Inbox} disabled={patches.length === 0} onClick={() => void upload()}>
            {t("drafts.open")}
          </Button>
          <p className="mt-1 text-pretty text-muted text-sm">{t("drafts.openHelp")}</p>
        </div>
      </Disclosure>
      <CommandPreview command={commandWith(true)} />
    </Form>
  );
}

function ConfirmDialog({
  preview,
  count,
  command,
}: {
  preview: EmailPreview;
  count: number;
  command: string;
}) {
  const { t } = useTranslation("patches");
  const { open, close } = useDialogHandle<boolean>();
  const { recipients, transcript } = preview;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      role="alertdialog"
      size="lg"
      title={t("send.sure", { count })}
      description={t("send.sureHelp")}
      onSubmit={() => close(true)}
      footer={
        <>
          <Button autoFocus onClick={() => close()}>
            {t("cancel")}
          </Button>
          <Button type="submit" variant="danger" icon={Send}>
            {t("send.confirm", { count: recipients.length })}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Banner
          tone="warning"
          className="rounded-control"
          title={t("send.recipients", { count: recipients.length })}
        >
          <ul className="mt-1 select-text">
            {recipients.map((recipient) => (
              <li key={recipient} className="font-medium">
                {recipient}
              </li>
            ))}
          </ul>
        </Banner>
        <Disclosure title={t("send.transcript")} defaultOpen={false}>
          <pre className="max-h-64 select-text overflow-auto rounded-control bg-sunken p-2 font-mono text-xs">
            {transcript}
          </pre>
        </Disclosure>
        <CommandPreview command={command} />
      </div>
    </Dialog>
  );
}
