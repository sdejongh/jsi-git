import {
  ChevronDown,
  Eraser,
  FilePlus2,
  GitCommitHorizontal,
  History,
  type LucideIcon,
  PencilLine,
  Settings2,
  ShieldAlert,
  SlidersHorizontal,
  Users,
  WrapText,
  Wrench,
  X,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  cn,
  Explain,
  IconButton,
  Input,
  Menu,
  type MenuEntry,
  openDialog,
  Select,
  Textarea,
} from "@/components";
import { guard } from "@/extensions/actions";
import type { RepoId } from "@/ipc/types";
import { startAmend, startCorrection, summaryId } from "./aim";
import { CorrectCommitDialog, corrections, RecentMessagesDialog } from "./dialogs";
import { IdentityForm } from "./IdentityForm";
import { COMFORTABLE, formatPerson, LONG, splitTemplate, wrapText } from "./message";
import { OptionsDrawer } from "./OptionsDrawer";
import { PersonInput } from "./PersonInput";
import { ProblemPanel } from "./ProblemPanel";
import { withoutOption } from "./plan";
import { leaveAim, useCommitSession, usePreferences } from "./store";
import { type CommitFormState, useCommitForm } from "./useCommitForm";

/** The forms on screen, for commands that act on them. */
export const activeForms = new Map<RepoId, { send: (pushes?: boolean) => void }>();

/** Writes the message and commits, under the list of changes. */
export function CommitForm({ repoId }: { repoId: RepoId }) {
  const form = useCommitForm(repoId);
  if (form.isLoading || form.isIdle) return null;
  if (form.isWaiting) return <Waiting />;
  return <OpenForm repoId={repoId} form={form} />;
}

/** While a rebase or a series is stopped by conflicts, its banner leads the way. */
function Waiting() {
  const { t } = useTranslation("commit");
  return (
    <p className="shrink-0 text-pretty border-line border-t bg-surface p-pad text-muted text-sm">
      {t("operation.waiting")}
    </p>
  );
}

function OpenForm({ repoId, form }: { repoId: RepoId; form: CommitFormState }) {
  const { t } = useTranslation("commit");
  const { draft, plan, isBusy, update } = form;
  const problem = useCommitSession((state) => state.problems[repoId] ?? null);
  const pushesByDefault = usePreferences((state) => state.pushes);
  const [isAsked, setAsked] = useState(false);
  const { aim } = draft;
  const isSilent = aim.type === "older" && aim.how === "fixup";
  const canPush = !form.isPublished && !plan.isAside;

  const send = (pushes = pushesByDefault) => {
    if (isBusy) return;
    if (plan.obstacle === "summary") {
      setAsked(true);
      document.getElementById(summaryId)?.focus();
    }
    if (plan.obstacle === null) {
      setAsked(false);
      void form.send(pushes && canPush);
    }
  };
  useEffect(() => {
    activeForms.set(repoId, { send });
    return () => void activeForms.delete(repoId);
  });

  return (
    <section
      aria-label={t("title")}
      className="@container max-h-[72%] shrink-0 overflow-y-auto border-line border-t bg-surface"
    >
      {/* Where there is room, the button goes on the side and leaves the height to the files. */}
      <div className="flex flex-col gap-2 p-pad compact:gap-1.5 compact:py-2 @min-[900px]:flex-row @min-[900px]:gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-2 empty:hidden compact:gap-1.5">
          <AimBar repoId={repoId} form={form} />
          {problem && <ProblemPanel repoId={repoId} problem={problem} form={form} />}
          {plan.obstacle === "identity" && form.identity && (
            <IdentityForm repoId={repoId} identity={form.identity} />
          )}
          {!isSilent && (
            <MessageFields
              form={form}
              isMissing={isAsked && plan.obstacle === "summary"}
              isShort={problem !== null || plan.obstacle === "identity"}
            />
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-2 compact:gap-1.5 @min-[900px]:w-72 @min-[900px]:shrink-0">
          {!isSilent && <CoAuthors repoId={repoId} form={form} />}
          <ActiveOptions form={form} />
          {form.signingProblem && !problem && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              <span className="flex min-w-0 flex-1 basis-48 items-start gap-2 text-pretty">
                <ShieldAlert className="mt-0.5 size-icon shrink-0 text-conflict" aria-hidden />
                {t(`signing.problem.${form.signingProblem}`)}
              </span>
              <Button size="sm" variant="ghost" onClick={() => update({ signing: { type: "never" } })}>
                {t("problem.unsigned")}
              </Button>
            </div>
          )}
          <Hint form={form} />
          <div className="sticky bottom-0 -my-1 flex items-center gap-1 bg-surface py-1 @min-[900px]:mt-auto">
            <Tools repoId={repoId} form={form} />
            <SendButton
              form={form}
              canPush={canPush}
              pushes={pushesByDefault && canPush}
              onSend={send}
              repoId={repoId}
            />
          </div>
        </div>
      </div>
      <OptionsDrawer repoId={repoId} form={form} />
    </section>
  );
}

/* ------------------------------------------------------- what the form is for */

/** Says that the form does something else than a new commit, and how to leave that. */
function AimBar({ repoId, form }: { repoId: RepoId; form: CommitFormState }) {
  const { t } = useTranslation("commit");
  const { aim } = form.draft;
  const { repo, plan } = form;
  if (aim.type === "new") {
    if (!repo?.operation || !(plan.isAside || plan.action === "finish")) return null;
    const { kind } = repo.operation;
    const text = plan.action === "finish" ? t(`operation.${kind}`) : t("operation.aside");
    return <p className="text-pretty text-muted text-sm">{text}</p>;
  }
  return (
    <div className="rounded-control bg-accent-soft py-1.5 pr-1 pl-3 text-sm">
      <div className="flex items-center gap-2">
        {aim.type === "amend" ? (
          <PencilLine className="size-icon shrink-0 text-accent-text" aria-hidden />
        ) : (
          <Wrench className="size-icon shrink-0 text-accent-text" aria-hidden />
        )}
        <span className="min-w-0 flex-1 truncate" title={aim.type === "older" ? aim.subject : undefined}>
          {aim.type === "amend" ? (
            <strong className="font-semibold">{t("amend.title")}</strong>
          ) : (
            <>
              {t("correct.of")} <strong className="font-semibold">{aim.subject}</strong>
            </>
          )}
        </span>
        <IconButton icon={X} size="sm" label={t("leaveAim")} onClick={() => leaveAim(repoId)} />
      </div>
      {aim.type === "amend" && form.isPublished && (
        <p className="mt-0.5 mb-1 text-pretty pr-2">
          <strong className="font-semibold text-conflict">{t("amend.published")}</strong>{" "}
          {t("amend.publishedHelp")}
        </p>
      )}
      {aim.type === "older" && (
        <div className="mt-1 mr-2 mb-1">
          <Select
            size="sm"
            className="w-full"
            label={t("correct.how")}
            value={aim.how}
            onValueChange={(how) => void guard(repoId, () => startCorrection(repoId, aim, how))}
            options={corrections.map((value) => ({ value, label: t(`correct.${value}`) }))}
          />
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ message */

function MessageFields({
  form,
  isMissing,
  isShort,
}: {
  form: CommitFormState;
  isMissing: boolean;
  /** Something else needs the height. */
  isShort: boolean;
}) {
  const { t } = useTranslation("commit");
  const { draft, update, mode } = form;
  const { length } = draft.summary;
  const isLong = length > LONG;
  const isNote = draft.aim.type === "older" && draft.aim.how === "squash";
  const lines = draft.description
    .split("\n")
    .reduce((sum, line) => sum + 1 + Math.floor(line.length / 60), 0);
  // On a small screen, the files need the room more.
  const smallest = mode === "guided" && !isShort && window.innerHeight >= 800 ? 3 : 2;
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter" || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    document.getElementById("commit-description")?.focus();
  };
  return (
    <>
      <div>
        <div className="relative">
          <Input
            id={summaryId}
            aria-label={t(isNote ? "note" : "summary")}
            aria-invalid={isMissing || undefined}
            aria-describedby={isMissing || isLong ? "commit-summary-hint" : undefined}
            placeholder={t(isNote ? "note" : mode === "guided" ? "summaryPlaceholder" : "summary")}
            spellCheck
            value={draft.summary}
            onChange={(event) => update({ summary: event.target.value })}
            onKeyDown={onKeyDown}
            className={cn("font-medium", length > COMFORTABLE - 15 && "pr-10 compact:pr-9")}
          />
          {length > COMFORTABLE - 15 && (
            <span
              className={cn(
                "tabular -translate-y-1/2 pointer-events-none absolute top-1/2 right-2.5 text-xs",
                isLong ? "font-semibold text-conflict" : length > COMFORTABLE ? "text-fg" : "text-subtle",
              )}
              aria-hidden
            >
              {length}
            </span>
          )}
        </div>
        {(isMissing || (isLong && !isShort)) && (
          <p
            id="commit-summary-hint"
            role={isMissing ? "alert" : undefined}
            className={cn("mt-1 text-pretty text-sm", isMissing ? "text-danger" : "text-muted")}
          >
            {isMissing ? t("summaryMissing") : t("summaryLong", { count: length, max: COMFORTABLE })}
          </p>
        )}
      </div>
      <Textarea
        id="commit-description"
        aria-label={t("description")}
        placeholder={t(mode === "guided" ? "descriptionPlaceholder" : "description")}
        spellCheck
        rows={Math.min(isShort ? 4 : 10, Math.max(smallest, lines))}
        value={draft.description}
        onChange={(event) => update({ description: event.target.value })}
        className="min-h-0 resize-none compact:py-1"
      />
    </>
  );
}

/* ------------------------------------------------------- people and options */

const chipClass =
  "inline-flex h-6 min-w-0 max-w-full items-center gap-1.5 rounded-full border border-line bg-canvas pr-0.5 pl-2.5 text-sm";

function Chip({
  text,
  title,
  label,
  onRemove,
}: {
  text: string;
  title?: string;
  label: string;
  onRemove: () => void;
}) {
  return (
    <span className={chipClass} title={title}>
      <span className="min-w-0 truncate">{text}</span>
      <button
        type="button"
        aria-label={label}
        title={label}
        onClick={onRemove}
        className="rounded-full p-1 text-subtle hover:bg-hover hover:text-fg"
      >
        <X className="size-3" aria-hidden />
      </button>
    </span>
  );
}

function CoAuthors({ repoId, form }: { repoId: RepoId; form: CommitFormState }) {
  const { t } = useTranslation("commit");
  const isOpen = useCommitSession((state) => state.coAuthorsOpen[repoId] ?? false);
  const setOpen = useCommitSession((state) => state.setCoAuthorsOpen);
  const { coAuthors } = form.draft;
  if (!isOpen && coAuthors.length === 0) return null;
  const own = form.identity?.email?.value;
  const emails = coAuthors.map((person) => person.email);
  return (
    <div className="flex flex-col gap-1.5">
      {coAuthors.length > 0 && (
        <ul aria-label={t("coAuthors.label")} className="flex flex-wrap gap-1.5">
          {coAuthors.map((person) => (
            <li key={person.email} className="flex min-w-0 max-w-full">
              <Chip
                text={person.name}
                title={formatPerson(person)}
                label={t("coAuthors.remove", { name: person.name })}
                onRemove={() =>
                  form.update({ coAuthors: coAuthors.filter((item) => item.email !== person.email) })
                }
              />
            </li>
          ))}
        </ul>
      )}
      {isOpen && (
        <PersonInput
          repoId={repoId}
          label={t("coAuthors.add")}
          placeholder={t("coAuthors.placeholder")}
          autoFocus
          excluded={own ? [...emails, own] : emails}
          onAdd={(person) =>
            !emails.includes(person.email) && form.update({ coAuthors: [...coAuthors, person] })
          }
          onEscape={() => setOpen(repoId, false)}
        />
      )}
    </div>
  );
}

function ActiveOptions({ form }: { form: CommitFormState }) {
  const { t } = useTranslation("commit");
  const { options, draft, update } = form;
  if (options.length === 0) return null;
  return (
    <ul aria-label={t("options.active")} className="flex flex-wrap gap-1.5">
      {options.map((option) => {
        const text = t(`active.${option}`, { name: draft.author?.name });
        return (
          <li key={option} className="flex min-w-0 max-w-full">
            <Chip
              text={text}
              label={t("options.remove", { option: text })}
              onRemove={() => update(withoutOption[option])}
            />
          </li>
        );
      })}
    </ul>
  );
}

/** One sentence above the button, when what it does needs an explanation. */
function Hint({ form }: { form: CommitFormState }) {
  const { t } = useTranslation("commit");
  const { plan, counts } = form;
  // The banner of the operation and the list already lead to the conflicts.
  if (plan.obstacle === "conflicts") {
    return <p className="text-conflict text-sm">{t("hint.conflicts", { count: counts.conflicts })}</p>;
  }
  if (plan.obstacle === "identity") return null;
  if (plan.obstacle === "nothing")
    return <p className="text-pretty text-muted text-sm">{t("hint.nothing")}</p>;
  if (plan.stagesAll) return <Explain>{t("hint.commitAll")}</Explain>;
  if (plan.action === "amendMessage" && counts.others > 0) return <Explain>{t("hint.amendMessage")}</Explain>;
  if (plan.action === "correct") return <Explain>{t("hint.correct")}</Explain>;
  return null;
}

/* ------------------------------------------------------------------ buttons */

function Tools({ repoId, form }: { repoId: RepoId; form: CommitFormState }) {
  const { t } = useTranslation("commit");
  const { draft, update, mode, repo, template } = form;
  const { setCoAuthorsOpen, setOptionsOpen, coAuthorsOpen } = useCommitSession();
  const isAmend = draft.aim.type === "amend";
  const headSha = repo?.headSha ?? null;
  const wrapped = wrapText(draft.description);
  const toggleAmend = () =>
    isAmend ? leaveAim(repoId) : headSha && void guard(repoId, () => startAmend(repoId, headSha));
  const item = (id: string, icon: LucideIcon, onSelect: () => void, extra: object = {}): MenuEntry => ({
    id,
    label: t(`tool.${id}`),
    icon,
    onSelect,
    ...extra,
  });
  const recent = () => void openDialog(<RecentMessagesDialog repoId={repoId} />);
  const isGuided = mode === "guided";
  const entries = (): MenuEntry[] => [
    ...(headSha ? [item("amend", PencilLine, toggleAmend, { checked: isAmend })] : []),
    item("correct", Wrench, () => void openDialog(<CorrectCommitDialog repoId={repoId} />)),
    { type: "separator", id: "message-separator" },
    item("coAuthors", Users, () => setCoAuthorsOpen(repoId, true)),
    item("recent", History, recent),
    ...(template
      ? [
          item("template", FilePlus2, () => {
            const text = splitTemplate(template.text, template.commentPrefix);
            update({ ...text, proposed: { ...text, from: "template" } });
          }),
        ]
      : []),
    ...(wrapped !== draft.description
      ? [item("wrap", WrapText, () => update({ description: wrapped }))]
      : []),
    ...(draft.summary || draft.description
      ? [item("clear", Eraser, () => update({ summary: "", description: "" }))]
      : []),
    { type: "separator", id: "options-separator" },
    item("signoff", GitCommitHorizontal, () => update({ signoff: !form.signoff }), { checked: form.signoff }),
    item("options", Settings2, () => setOptionsOpen(true)),
  ];
  return (
    <div className="flex shrink-0 items-center">
      {!isGuided && (
        <>
          <IconButton
            icon={PencilLine}
            size="sm"
            label={t("tool.amend")}
            pressed={isAmend}
            disabled={!headSha}
            onClick={toggleAmend}
          />
          <IconButton
            icon={Users}
            size="sm"
            label={t("tool.coAuthors")}
            pressed={coAuthorsOpen[repoId] ?? false}
            onClick={() => setCoAuthorsOpen(repoId, !coAuthorsOpen[repoId])}
          />
          <IconButton
            icon={History}
            size="sm"
            label={t("tool.recent")}
            className="@max-[300px]:hidden"
            onClick={recent}
          />
        </>
      )}
      <Menu
        trigger={
          isGuided ? (
            <Button variant="ghost" icon={SlidersHorizontal} className="-ml-1.5 px-2.5 text-muted">
              {t("options.button")}
            </Button>
          ) : (
            <IconButton icon={SlidersHorizontal} size="sm" label={t("options.button")} />
          )
        }
        entries={entries}
      />
    </div>
  );
}

function SendButton({
  repoId,
  form,
  canPush,
  pushes,
  onSend,
}: {
  repoId: RepoId;
  form: CommitFormState;
  canPush: boolean;
  pushes: boolean;
  onSend: (pushes?: boolean) => void;
}) {
  const { t } = useTranslation("commit");
  const setPreferences = usePreferences((state) => state.set);
  const { plan, isBusy, counts } = form;
  const { obstacle, action, count } = plan;
  const isBlocked = obstacle !== null && obstacle !== "summary";
  // With nothing to commit there is no number to give.
  const label = action === "wait" ? t("action.only") : t(`action.${action}`, { count: Math.max(1, count) });
  const brief =
    action === "finish"
      ? t("action.finishBrief")
      : action === "amend" || action === "amendMessage"
        ? t("action.replace")
        : null;
  const full = pushes ? t("action.andPush", { action: label }) : label;
  return (
    <div className="ml-auto flex min-w-0">
      <Button
        variant="primary"
        disabled={isBlocked}
        loading={isBusy}
        title={`${full} (${t("shortcut")})`}
        aria-label={full}
        onClick={() => onSend(pushes)}
        className={cn("min-w-0 shrink px-3", canPush && "rounded-r-none")}
      >
        {/* Merging and amending take longer words. */}
        <span className={cn("truncate", brief ? "@max-[330px]:hidden" : "@max-[250px]:hidden")}>{full}</span>
        <span className={cn("hidden", brief ? "@max-[330px]:inline" : "@max-[250px]:inline")}>
          {brief ?? t("action.only")}
        </span>
      </Button>
      {canPush && (
        <Menu
          align="end"
          trigger={
            <Button
              variant="primary"
              disabled={isBlocked || isBusy}
              aria-label={t("action.more")}
              className="rounded-l-none border-accent-fg/30 border-l px-1.5 compact:px-1"
            >
              <ChevronDown className="size-icon" aria-hidden />
            </Button>
          }
          entries={() => [
            {
              id: "only",
              label: t("action.only"),
              shortcut: pushes ? "mod+shift+enter" : "mod+enter",
              onSelect: () => onSend(false),
            },
            {
              id: "push",
              label: t("action.push"),
              shortcut: pushes ? "mod+enter" : "mod+shift+enter",
              onSelect: () => onSend(true),
            },
            { type: "separator", id: "separator" },
            {
              id: "always",
              label: t("action.alwaysPush"),
              checked: pushes,
              onSelect: () => setPreferences({ pushes: !pushes }),
            },
          ]}
        />
      )}
      <span className="sr-only" aria-live="polite" key={repoId}>
        {counts.staged > 0 ? t("stagedCount", { count: counts.staged }) : ""}
      </span>
    </div>
  );
}
