import { Eye, EyeOff } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PromptAnswer } from "@/bindings/PromptAnswer";
import type { PromptKind } from "@/bindings/PromptKind";
import type { PromptRequest } from "@/bindings/PromptRequest";
import type { Remember } from "@/bindings/Remember";
import { Button, IconButton } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { Banner } from "@/components/Feedback";
import { Field } from "@/components/Field";
import { Input } from "@/components/Input";
import { Select } from "@/components/Select";
import { Slot } from "@/extensions/targets";
import { useKeyringProblem } from "@/ipc/credential";
import { replyToPrompt } from "@/ipc/prompt";
import { Origin } from "./PromptHost";

interface PromptDialogProps {
  request: PromptRequest;
  /** Waits for the reply, then closes. */
  settle: (reply: Promise<void>) => Promise<void>;
}

/** These are answered by yes or no. */
const yesOrNo: PromptKind[] = ["hostKey", "confirm"];

export function PromptDialog({ request, settle }: PromptDialogProps) {
  const reply = (answer: PromptAnswer) => void settle(replyToPrompt(request.id, answer));
  if (request.kind === "notice") return <Notice request={request} reply={reply} />;
  if (yesOrNo.includes(request.kind)) return <YesOrNo request={request} reply={reply} />;
  return <Secret request={request} reply={reply} />;
}

interface QuestionProps {
  request: PromptRequest;
  reply: (answer: PromptAnswer) => void;
}

/** What git or ssh wrote, for those who want to check. */
function Original({ message }: { message: string }) {
  const { t } = useTranslation("prompts");
  return (
    <details className="text-sm">
      <summary className="cursor-default text-muted hover:text-fg">{t("original")}</summary>
      <code className="mt-1.5 block max-h-32 select-text overflow-auto whitespace-pre-wrap break-all rounded-control bg-sunken px-3 py-2 text-muted">
        {message}
      </code>
    </details>
  );
}

function Body({ request, children }: { request: PromptRequest; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-4 compact:gap-3">
      {children}
      <Origin opId={request.opId} repoId={request.repoId} />
      <Original message={request.message} />
    </div>
  );
}

/** The last choice is offered again: a name and its password come one after the other. */
let lastRemember: Remember = "session";

/** A name, a password, a passphrase or a code. What is typed stays in this component, and goes only to git. */
function Secret({ request, reply }: QuestionProps) {
  const { t } = useTranslation("prompts");
  const { kind, host, username, keyPath, canRemember, isRetry } = request;
  const [value, setValue] = useState("");
  const [visible, setVisible] = useState(kind === "username");
  const [remember, setRemember] = useState<Remember>(lastRemember);
  const keyringProblem = useKeyringProblem(canRemember);
  const chosen = remember === "keyring" && keyringProblem ? "session" : remember;
  const values = { host: host ?? t("aServer"), username, path: keyPath };
  const submit = () => {
    if (value === "") return;
    if (canRemember) lastRemember = chosen;
    reply({ type: "value", value, remember: canRemember ? chosen : "no" });
  };
  const detail = kind === "password" && username ? "passwordFor" : kind;
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && reply({ type: "cancel" })}
      title={t(`${kind}.title`, values)}
      description={t(`${detail}.why`, values)}
      onSubmit={submit}
      footer={
        <>
          <Button onClick={() => reply({ type: "cancel" })}>{t("components:cancel")}</Button>
          <Button type="submit" variant="primary" disabled={value === ""}>
            {t(`${kind}.submit`)}
          </Button>
        </>
      }
    >
      <Body request={request}>
        {isRetry && <Banner tone="danger" title={t("refused")} className="rounded-control" />}
        {kind === "username" && <Slot name="prompt.signIn" request={request} reply={reply} />}
        {kind === "passphrase" && keyPath && (
          <code className="select-text break-all text-muted text-sm">{keyPath}</code>
        )}
        <Field label={t(`${kind}.label`)} help={t(`${kind}.help`)}>
          <div className="flex gap-2">
            <Input
              autoFocus
              mono={kind !== "username"}
              type={visible ? "text" : "password"}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              autoCapitalize="off"
              autoCorrect="off"
            />
            {kind !== "username" && (
              <IconButton
                icon={visible ? EyeOff : Eye}
                label={visible ? t("hide") : t("show")}
                onClick={() => setVisible(!visible)}
              />
            )}
          </div>
        </Field>
        {canRemember && (
          <Field
            label={t("remember.label")}
            help={keyringProblem ? t("remember.noKeyring") : t(`remember.${chosen}Help`)}
          >
            <Select<Remember>
              value={chosen}
              onValueChange={setRemember}
              options={[
                { value: "no", label: t("remember.no") },
                { value: "session", label: t("remember.session") },
                { value: "keyring", label: t("remember.keyring"), disabled: keyringProblem !== null },
              ]}
            />
          </Field>
        )}
      </Body>
    </Dialog>
  );
}

function YesOrNo({ request, reply }: QuestionProps) {
  const { t } = useTranslation("prompts");
  const { kind, host, fingerprint, message } = request;
  const isHostKey = kind === "hostKey";
  const refuse = () => reply({ type: "confirm", accepted: false });
  return (
    <Dialog
      open
      role="alertdialog"
      onOpenChange={(open) => !open && refuse()}
      title={isHostKey ? t("hostKey.title", { host: host ?? t("aServer") }) : t("confirm.title")}
      description={isHostKey ? t("hostKey.why") : message}
      footer={
        <>
          <Button autoFocus onClick={refuse}>
            {isHostKey ? t("hostKey.refuse") : t("confirm.no")}
          </Button>
          <Button variant="primary" onClick={() => reply({ type: "confirm", accepted: true })}>
            {isHostKey ? t("hostKey.accept") : t("confirm.yes")}
          </Button>
        </>
      }
    >
      <Body request={request}>
        {isHostKey && fingerprint && (
          <div>
            <p className="font-medium">{t("hostKey.fingerprint")}</p>
            <code className="mt-1.5 block select-text break-all rounded-control border border-line bg-sunken px-3 py-2">
              {fingerprint}
            </code>
            <p className="mt-1.5 text-pretty text-muted text-sm">{t("hostKey.check")}</p>
          </div>
        )}
      </Body>
    </Dialog>
  );
}

/** Nothing to type, such as touching a security key. Closes when it is done. */
function Notice({ request, reply }: QuestionProps) {
  const { t } = useTranslation("prompts");
  const cancel = () => reply({ type: "cancel" });
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && cancel()}
      title={t("notice.title")}
      description={request.message}
      footer={<Button onClick={cancel}>{t("components:cancel")}</Button>}
    >
      <Origin opId={request.opId} repoId={request.repoId} />
    </Dialog>
  );
}
