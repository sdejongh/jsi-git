import { ExternalLink, MoreHorizontal } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Comment } from "@/bindings/forge/Comment";
import type { User } from "@/bindings/forge/User";
import { Avatar } from "../Avatar";
import { Button, IconButton } from "../Button";
import { cn } from "../cn";
import { Textarea } from "../Input";
import { Menu } from "../Menu";
import { RelativeTime } from "../Text";
import { Markdown } from "./Markdown";
import { browse } from "./run";

/** Milliseconds of a date of a platform, or null when there is none. */
export function timeOf(date: string | null | undefined): number | null {
  const time = date ? Date.parse(date) : Number.NaN;
  return Number.isNaN(time) ? null : time;
}

export function When({ date, className }: { date: string | null | undefined; className?: string }) {
  const time = timeOf(date);
  return time === null ? null : <RelativeTime value={time} className={className} />;
}

export function Person({ user }: { user: User | null }) {
  const { t } = useTranslation("forge");
  // An account that was deleted leaves its comments.
  const login = user?.login ?? t("ghost");
  return (
    <span className="inline-flex min-w-0 items-center gap-2" title={user?.name ?? undefined}>
      <Avatar name={user?.name || login} size={20} />
      <span className="truncate font-medium">{login}</span>
    </span>
  );
}

/** What someone wrote: a description, a comment, a review. */
export function CommentCard({
  comment,
  base,
  title,
  isOptional,
  children,
  className,
}: {
  comment: Pick<Comment, "author" | "body" | "createdAt"> & Partial<Comment>;
  base: string;
  /** After the name of the author, such as "approved". */
  title?: ReactNode;
  /** Says nothing when there is no text. */
  isOptional?: boolean;
  children?: ReactNode;
  className?: string;
}) {
  const { t } = useTranslation("forge");
  const { author, body, createdAt, updatedAt, webUrl } = comment;
  const isEdited =
    createdAt && updatedAt && (timeOf(updatedAt) ?? 0) - (timeOf(createdAt) ?? 0) > 60_000;
  return (
    <article className={cn("rounded-panel border border-line bg-raised", className)}>
      <header className="flex min-h-9 flex-wrap items-center gap-x-2 gap-y-0.5 px-3 pt-2 text-sm compact:min-h-7 compact:pt-1">
        <Person user={author} />
        {title}
        <When date={createdAt} className="text-muted" />
        {isEdited && <span className="text-subtle">{t("comment.edited")}</span>}
        {webUrl && (
          <span className="ml-auto">
            <Menu
              align="end"
              trigger={<IconButton icon={MoreHorizontal} size="sm" label={t("comment.actions")} />}
              entries={[
                {
                  id: "browse",
                  label: t("openInBrowser"),
                  icon: ExternalLink,
                  onSelect: () => void browse(webUrl),
                },
              ]}
            />
          </span>
        )}
      </header>
      <div className="px-3 pt-1 pb-3 compact:pb-2">
        {body.trim() === "" ? (
          !isOptional && <p className="text-muted italic">{t("comment.empty")}</p>
        ) : (
          <Markdown text={body} base={base} />
        )}
        {children}
      </div>
    </article>
  );
}

/** What was typed and not sent yet, so that looking at something else does not lose it. */
const drafts = new Map<string, string>();

export function useDraft(key: string): [string, (text: string) => void] {
  const [state, setState] = useState({ key, text: drafts.get(key) ?? "" });
  const text = state.key === key ? state.text : (drafts.get(key) ?? "");
  return [
    text,
    (next) => {
      if (next === "") drafts.delete(key);
      else drafts.set(key, next);
      setState({ key, text: next });
    },
  ];
}

/** Text in Markdown, with a preview. */
export function MarkdownInput({
  value,
  onChange,
  base,
  label,
  placeholder,
  rows = 4,
  autoFocus,
  onSubmit,
}: {
  value: string;
  onChange: (value: string) => void;
  base: string;
  label: string;
  placeholder?: string;
  rows?: number;
  autoFocus?: boolean;
  /** Ctrl+Enter. */
  onSubmit?: () => void;
}) {
  const { t } = useTranslation("forge");
  const [preview, setPreview] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      {preview ? (
        <div className="min-h-20 rounded-control border border-line bg-raised px-3 py-2">
          <Markdown text={value} base={base} />
        </div>
      ) : (
        <Textarea
          aria-label={label}
          placeholder={placeholder}
          rows={rows}
          // biome-ignore lint/a11y/noAutofocus: opened by the user to write
          autoFocus={autoFocus}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
            event.preventDefault();
            onSubmit?.();
          }}
        />
      )}
      <button
        type="button"
        disabled={value.trim() === ""}
        onClick={() => setPreview(!preview)}
        className="self-start rounded px-1 text-muted text-sm underline underline-offset-2 hover:text-fg disabled:invisible"
      >
        {t(preview ? "comment.write" : "comment.preview")}
      </button>
    </div>
  );
}

/** Writes a comment. `send` resolves with whether it was sent: otherwise the text stays. */
export function Composer({
  draftKey,
  base,
  label,
  submitLabel,
  placeholder,
  rows,
  autoFocus,
  send,
  onCancel,
  extra,
}: {
  draftKey: string;
  base: string;
  label: string;
  submitLabel: string;
  placeholder?: string;
  rows?: number;
  autoFocus?: boolean;
  send: (text: string) => Promise<boolean>;
  onCancel?: () => void;
  /** Other buttons, before the one that sends. */
  extra?: ReactNode;
}) {
  const { t } = useTranslation("forge");
  const [text, setText] = useDraft(draftKey);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (text.trim() === "" || busy) return;
    setBusy(true);
    if (await send(text)) setText("");
    setBusy(false);
  };
  return (
    <div className="relative flex flex-col gap-2">
      <MarkdownInput
        value={text}
        onChange={setText}
        base={base}
        label={label}
        placeholder={placeholder}
        rows={rows}
        autoFocus={autoFocus}
        onSubmit={() => void submit()}
      />
      <div className="flex flex-wrap justify-end gap-2">
        {onCancel && (
          <Button size="sm" onClick={onCancel}>
            {t("components:cancel")}
          </Button>
        )}
        {extra}
        <Button
          size="sm"
          variant="primary"
          disabled={text.trim() === ""}
          loading={busy}
          onClick={() => void submit()}
        >
          {submitLabel}
        </Button>
      </div>
    </div>
  );
}
