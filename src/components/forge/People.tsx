import { Pencil } from "lucide-react";
import { Popover } from "radix-ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Label } from "@/bindings/forge/Label";
import type { Subject } from "@/bindings/forge/Subject";
import type { User } from "@/bindings/forge/User";
import { listAssignableUsers, listLabels, setAssignees, setLabels, usePlace } from "@/ipc/forge";
import { Avatar } from "../Avatar";
import { IconButton } from "../Button";
import { cn } from "../cn";
import { ErrorState, SkeletonRows } from "../Feedback";
import { SearchInput } from "../Input";
import { Checkbox } from "../Toggle";
import type { Hosted } from "./hosted";
import { runOnPlatform } from "./run";

/** The colour is a dot: as a background, half of those people choose make the text unreadable. */
export function LabelChip({ label, className }: { label: Label; className?: string }) {
  return (
    <span
      title={label.description ?? undefined}
      className={cn(
        "inline-flex max-w-44 shrink-0 items-center gap-1.5 rounded-full border border-line bg-raised px-2 py-px text-xs",
        className,
      )}
    >
      <span
        aria-hidden
        className="size-2 shrink-0 rounded-full border border-fg/20"
        style={{
          background: /^#[0-9a-f]{6}$/i.test(label.color ?? "") ? (label.color as string) : undefined,
        }}
      />
      <span className="truncate">{label.name}</span>
    </span>
  );
}

interface PickManyProps<T> {
  label: string;
  items: readonly T[] | undefined;
  error: unknown;
  onRetry: () => void;
  keyOf: (item: T) => string;
  textOf?: (item: T) => string;
  chosen: readonly string[];
  /** Called when the list closes, if something changed. */
  onChange: (keys: string[]) => void;
  /** Called at the first opening, to read the choices. */
  onOpen: () => void;
  renderItem: (item: T) => ReactNode;
  /** The platform has more than what is listed. */
  truncated?: boolean;
  trigger: ReactNode;
}

/** Chooses several things in a list that can be searched. */
function PickMany<T>({
  label,
  items,
  error,
  onRetry,
  keyOf,
  textOf = keyOf,
  chosen,
  onChange,
  onOpen,
  renderItem,
  truncated,
  trigger,
}: PickManyProps<T>) {
  const { t } = useTranslation("forge");
  const [draft, setDraft] = useState<string[] | null>(null);
  const [text, setText] = useState("");
  const current = draft ?? chosen;
  const wanted = text.trim().toLocaleLowerCase();
  const shown = items?.filter((item) => textOf(item).toLocaleLowerCase().includes(wanted));
  const close = () => {
    if (draft && (draft.length !== chosen.length || draft.some((key) => !chosen.includes(key))))
      onChange(draft);
    setDraft(null);
    setText("");
  };
  return (
    <Popover.Root
      open={draft !== null}
      onOpenChange={(open) => {
        if (!open) return close();
        onOpen();
        setDraft([...chosen]);
      }}
    >
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          collisionPadding={12}
          aria-label={label}
          className="z-50 flex w-72 flex-col overflow-hidden rounded-panel border border-line bg-raised shadow-raised outline-none"
        >
          <SearchInput value={text} onValueChange={setText} label={label} className="m-2" />
          <div className="max-h-64 min-h-16 overflow-y-auto px-3 pb-2">
            {error ? (
              <ErrorState error={error} onRetry={onRetry} />
            ) : !shown ? (
              <SkeletonRows count={3} />
            ) : shown.length === 0 ? (
              <p className="py-3 text-center text-muted text-sm">{t("pick.none")}</p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {shown.map((item) => {
                  const key = keyOf(item);
                  return (
                    <li key={key}>
                      <Checkbox
                        label={renderItem(item)}
                        checked={current.includes(key)}
                        onCheckedChange={(checked) =>
                          setDraft(checked ? [...current, key] : current.filter((other) => other !== key))
                        }
                      />
                    </li>
                  );
                })}
              </ul>
            )}
            {truncated && <p className="pt-2 text-muted text-xs">{t("truncated")}</p>}
          </div>
          <p className="border-line border-t px-3 py-1.5 text-subtle text-xs">{t("pick.help")}</p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Reads the choices once something needs them. */
function useChoices<T>(
  hosted: Hosted,
  name: string,
  read: (hosted: Hosted) => Promise<{ items: T[]; truncated: boolean }>,
) {
  const [asked, setAsked] = useState(false);
  const query = usePlace(hosted, [name], () => read(hosted), { enabled: asked });
  return { ...query, ask: () => setAsked(true) };
}

export function LabelPicker({
  hosted,
  chosen,
  onChange,
  trigger,
}: {
  hosted: Hosted;
  chosen: readonly string[];
  onChange: (names: string[]) => void;
  trigger: ReactNode;
}) {
  const { t } = useTranslation("forge");
  const { data, error, refetch, ask } = useChoices(hosted, "labels", listLabels);
  return (
    <PickMany
      label={t("labels.search")}
      items={data?.items}
      truncated={data?.truncated}
      error={error}
      onRetry={() => void refetch()}
      onOpen={ask}
      keyOf={(label) => label.name}
      chosen={chosen}
      onChange={onChange}
      renderItem={(label) => <LabelChip label={label} />}
      trigger={trigger}
    />
  );
}

export function PeoplePicker({
  hosted,
  chosen,
  onChange,
  label,
  trigger,
}: {
  hosted: Hosted;
  chosen: readonly string[];
  onChange: (logins: string[]) => void;
  label?: string;
  trigger: ReactNode;
}) {
  const { t } = useTranslation("forge");
  const { data, error, refetch, ask } = useChoices(hosted, "people", listAssignableUsers);
  return (
    <PickMany
      label={label ?? t("assignees.search")}
      items={data?.items}
      truncated={data?.truncated}
      error={error}
      onRetry={() => void refetch()}
      onOpen={ask}
      keyOf={(user) => user.login}
      textOf={(user) => `${user.login} ${user.name ?? ""}`}
      chosen={chosen}
      onChange={onChange}
      renderItem={(user) => (
        <span className="flex min-w-0 items-center gap-2">
          <Avatar name={user.name || user.login} size={18} />
          <span className="truncate">{user.login}</span>
          {user.name && <span className="truncate text-muted text-sm">{user.name}</span>}
        </span>
      )}
      trigger={trigger}
    />
  );
}

/** A line of properties: what it is, its value, and the button that changes it. */
export function Property({
  name,
  children,
  action,
}: {
  name: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-7 items-start gap-2 text-sm compact:min-h-6">
      <span className="w-24 shrink-0 text-muted leading-7 compact:leading-6">{name}</span>
      <span className="flex min-h-7 min-w-0 flex-1 flex-wrap items-center gap-1.5 compact:min-h-6">
        {children}
      </span>
      {action}
    </div>
  );
}

/** The labels and the assignees of an issue or a pull request, each with its pencil. */
export function LabelsAndAssignees({
  hosted,
  subject,
  number,
  labels,
  assignees,
}: {
  hosted: Hosted;
  subject: Subject;
  number: number;
  labels: readonly Label[];
  assignees: readonly User[];
}) {
  const { t } = useTranslation("forge");
  const scope = subject === "issue" ? "issues" : "pulls";
  const change = (run: () => Promise<void>, title: string) =>
    void runOnPlatform({ place: hosted, title, run, reads: [[scope]] });
  const none = <span className="text-subtle">{t("none")}</span>;
  return (
    <>
      <Property
        name={t("labels.title")}
        action={
          <LabelPicker
            hosted={hosted}
            chosen={labels.map(({ name }) => name)}
            onChange={(names) =>
              change(() => setLabels(hosted, subject, number, names), t("labels.changing"))
            }
            trigger={<IconButton icon={Pencil} size="sm" label={t("labels.edit")} tooltip={false} />}
          />
        }
      >
        {labels.length === 0 ? none : labels.map((label) => <LabelChip key={label.name} label={label} />)}
      </Property>
      <Property
        name={t("assignees.title")}
        action={
          <PeoplePicker
            hosted={hosted}
            chosen={assignees.map(({ login }) => login)}
            onChange={(logins) =>
              change(() => setAssignees(hosted, subject, number, logins), t("assignees.changing"))
            }
            trigger={<IconButton icon={Pencil} size="sm" label={t("assignees.edit")} tooltip={false} />}
          />
        }
      >
        {assignees.length === 0
          ? none
          : assignees.map(({ login, name }) => (
              <span key={login} className="inline-flex items-center gap-1.5">
                <Avatar name={name || login} size={18} />
                {login}
              </span>
            ))}
      </Property>
    </>
  );
}
