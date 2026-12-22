import { Plus, Trash2, X } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Signing } from "@/bindings/Signing";
import {
  Avatar,
  Banner,
  Button,
  Checkbox,
  Drawer,
  Explain,
  Field,
  IconButton,
  Input,
  openDialog,
  Select,
} from "@/components";
import type { RepoId } from "@/ipc/types";
import { CorrectCommitDialog } from "./dialogs";
import { formatPerson, toLocalInput } from "./message";
import { PersonInput } from "./PersonInput";
import { isTrailerKey } from "./plan";
import { emptyDraft, useCommitSession } from "./store";
import type { CommitFormState } from "./useCommitForm";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mb-6 flex flex-col gap-3 border-line border-b pb-6 last:mb-0 last:border-0 last:pb-0 compact:mb-3 compact:gap-2 compact:pb-3">
      <h3 className="font-semibold">{title}</h3>
      {children}
    </section>
  );
}

/** Everything a commit can have and that few of them need. */
export function OptionsDrawer({ repoId, form }: { repoId: RepoId; form: CommitFormState }) {
  const { t } = useTranslation("commit");
  const isOpen = useCommitSession((state) => state.optionsOpen);
  const setOpen = useCommitSession((state) => state.setOptionsOpen);
  const { draft, update, signing } = form;
  const isAmend = draft.aim.type === "amend";
  const isLocked = isAmend && draft.resetAuthor;
  const { aim: _aim, summary: _summary, description: _description, proposed: _, ...defaults } = emptyDraft;
  const format = signing && t(`signing.format.${signing.format}`);
  const configured = signing?.signsCommits ? t("signing.defaultOn", { format }) : t("signing.defaultOff");
  return (
    <Drawer
      open={isOpen}
      onOpenChange={setOpen}
      title={t("options.title")}
      footer={
        <>
          <Button variant="ghost" className="mr-auto" onClick={() => update(defaults)}>
            {t("options.reset")}
          </Button>
          <Button variant="primary" onClick={() => setOpen(false)}>
            {t("options.done")}
          </Button>
        </>
      }
    >
      <Section title={t("options.content")}>
        <Checkbox
          checked={form.signoff}
          onCheckedChange={(signoff) => update({ signoff })}
          label={t("options.signoff")}
          help={t("options.signoffHelp")}
        />
        {!isAmend && (
          <Checkbox
            checked={draft.allowEmpty}
            onCheckedChange={(allowEmpty) => update({ allowEmpty })}
            label={t("options.empty")}
            help={t("options.emptyHelp")}
          />
        )}
        <Checkbox
          checked={draft.noVerify}
          onCheckedChange={(noVerify) => update({ noVerify })}
          label={t("options.noVerify")}
          help={t("options.noVerifyHelp")}
        />
        {draft.aim.type === "new" && (
          <div>
            <Button
              size="sm"
              onClick={() => {
                setOpen(false);
                void openDialog(<CorrectCommitDialog repoId={repoId} />);
              }}
            >
              {t("correct.command")}
            </Button>
            <Explain className="mt-1.5">{t("correct.guidance")}</Explain>
          </div>
        )}
      </Section>

      <Section title={t("signing.title")}>
        <Select<Signing["type"]>
          label={t("signing.title")}
          value={draft.signing.type}
          onValueChange={(type) => update({ signing: { type } })}
          options={[
            { value: "default", label: configured },
            { value: "always", label: t("signing.always") },
            { value: "never", label: t("signing.never") },
          ]}
        />
        {draft.signing.type === "always" && (
          <Field label={t("signing.key")} optional help={t("signing.keyHelp")}>
            <Input
              mono
              placeholder={signing?.key ?? ""}
              value={draft.signing.key ?? ""}
              onChange={(event) =>
                update({
                  signing: { type: "always", ...(event.target.value && { key: event.target.value }) },
                })
              }
            />
          </Field>
        )}
        {signing && draft.signing.type !== "never" && signing.key !== null && signing.problem === null && (
          <p className="truncate text-muted text-sm" title={signing.key}>
            {t("signing.using", { format, key: signing.key })}
          </p>
        )}
        {signing?.problem && draft.signing.type !== "never" && (
          <Banner
            tone="warning"
            title={t(`signing.problem.${signing.problem}`)}
            className="rounded-control px-3"
          >
            {t(`signing.problem.${signing.problem}Help`, { key: signing.key })}
          </Banner>
        )}
        <Explain>{t("signing.guidance")}</Explain>
      </Section>

      <Section title={t("author.title")}>
        {isAmend && (
          <Checkbox
            checked={draft.resetAuthor}
            onCheckedChange={(resetAuthor) => update({ resetAuthor, author: null, authorDate: "" })}
            label={t("author.reset")}
            help={t("author.resetHelp")}
          />
        )}
        {!isLocked &&
          (draft.author ? (
            <div className="flex items-center gap-2 rounded-control border border-line py-1 pr-1 pl-3">
              <Avatar name={draft.author.name} size={22} />
              <span className="min-w-0 flex-1 truncate">{formatPerson(draft.author)}</span>
              <IconButton
                icon={X}
                size="sm"
                label={t("author.remove")}
                onClick={() => update({ author: null })}
              />
            </div>
          ) : (
            <Field label={t("author.other")} optional help={t("author.help")}>
              <PersonInput repoId={repoId} onAdd={(author) => update({ author })} />
            </Field>
          ))}
        {!isLocked && (
          <DateField
            label={t("date.author")}
            help={t("date.authorHelp")}
            value={draft.authorDate}
            onChange={(authorDate) => update({ authorDate })}
          />
        )}
        <DateField
          label={t("date.committer")}
          help={t("date.committerHelp")}
          value={draft.committerDate}
          onChange={(committerDate) => update({ committerDate })}
        />
      </Section>

      <Section title={t("trailers.title")}>
        <p className="text-pretty text-muted text-sm">{t("trailers.help")}</p>
        {draft.trailers.map((trailer, i) => {
          const change = (values: Partial<typeof trailer>) =>
            update({ trailers: draft.trailers.map((item, k) => (k === i ? { ...item, ...values } : item)) });
          const isWrong = trailer.key !== "" && !isTrailerKey(trailer.key);
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity of their own
            <div key={i}>
              <div className="flex items-center gap-2">
                <Input
                  className="w-2/5 shrink-0"
                  aria-label={t("trailers.key")}
                  aria-invalid={isWrong || undefined}
                  placeholder="Refs"
                  value={trailer.key}
                  onChange={(event) => change({ key: event.target.value })}
                />
                <Input
                  aria-label={t("trailers.value")}
                  placeholder="#214"
                  value={trailer.value}
                  onChange={(event) => change({ value: event.target.value })}
                />
                <IconButton
                  icon={Trash2}
                  size="sm"
                  label={t("trailers.remove")}
                  onClick={() => update({ trailers: draft.trailers.filter((_, k) => k !== i) })}
                />
              </div>
              {isWrong && <p className="mt-1 text-danger text-sm">{t("trailers.keyError")}</p>}
            </div>
          );
        })}
        <Button
          size="sm"
          icon={Plus}
          className="self-start"
          onClick={() => update({ trailers: [...draft.trailers, { key: "", value: "" }] })}
        >
          {t("trailers.add")}
        </Button>
      </Section>
    </Drawer>
  );
}

function DateField({
  label,
  help,
  value,
  onChange,
}: {
  label: string;
  help: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation("commit");
  return value === "" ? (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="font-medium">{label}</p>
        <p className="text-pretty text-muted text-sm">{t("date.now")}</p>
      </div>
      <Button
        size="sm"
        aria-label={t("date.choose", { label })}
        onClick={() => onChange(toLocalInput(new Date()))}
      >
        {t("date.change")}
      </Button>
    </div>
  ) : (
    <div className="flex items-end gap-2">
      <Field label={label} help={help} className="flex-1">
        <Input type="datetime-local" value={value} onChange={(event) => onChange(event.target.value)} />
      </Field>
      <IconButton icon={X} label={t("date.reset")} className="self-center" onClick={() => onChange("")} />
    </div>
  );
}
