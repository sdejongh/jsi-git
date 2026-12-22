import { UserPlus } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Avatar, cn, Input } from "@/components";
import { useShortlog } from "@/ipc/history";
import type { RepoId } from "@/ipc/types";
import { formatPerson, type PersonName, parsePerson } from "./message";

const everyone = { merges: false };
const MAX = 5;

/** A person: chosen among the authors of the history, or written as "Name <address>". */
export function PersonInput({
  repoId,
  label,
  placeholder,
  excluded = [],
  autoFocus,
  onAdd,
  onEscape,
}: {
  repoId: RepoId;
  /** Needed outside a <Field>. */
  label?: string;
  placeholder?: string;
  /** Addresses that are already there. */
  excluded?: readonly string[];
  autoFocus?: boolean;
  onAdd: (person: PersonName) => void;
  onEscape?: () => void;
}) {
  const { t } = useTranslation("commit");
  const id = useId();
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const [isOpen, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!autoFocus) return;
    // The menu that opened the field gives the focus back to its button first.
    const timer = setTimeout(() => input.current?.focus(), 60);
    return () => clearTimeout(timer);
  }, [autoFocus]);
  const { data: authors } = useShortlog(repoId, everyone);
  const written = parsePerson(text);
  const matches = useMemo(() => {
    const words = text.toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return (authors ?? [])
      .filter(({ name, email }) => {
        const own = `${name} <${email}>`.toLocaleLowerCase();
        return !excluded.includes(email) && words.every((word) => own.includes(word));
      })
      .slice(0, MAX);
  }, [authors, excluded, text]);
  const options: PersonName[] =
    written && !matches.some((item) => item.email === written.email) ? [written, ...matches] : matches;
  const current = Math.min(active, options.length - 1);

  const choose = (person: PersonName | undefined) => {
    if (!person) return;
    onAdd({ name: person.name, email: person.email });
    setText("");
    setActive(0);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      const step = event.key === "ArrowDown" ? 1 : -1;
      if (options.length > 0) setActive((current + step + options.length) % options.length);
    } else if (event.key === "Enter" && !event.ctrlKey && !event.metaKey) {
      // Never submits the form around it.
      event.preventDefault();
      if (text.trim() !== "" || isOpen) choose(options[current]);
    } else if (event.key === "Escape") {
      if (text !== "" || (isOpen && !onEscape)) {
        event.stopPropagation();
        setText("");
        setOpen(false);
      } else onEscape?.();
    }
  };

  return (
    <div>
      <Input
        role="combobox"
        aria-label={label}
        aria-expanded={isOpen && options.length > 0}
        aria-controls={`${id}-list`}
        aria-activedescendant={isOpen && options.length > 0 ? `${id}-${current}` : undefined}
        aria-autocomplete="list"
        placeholder={placeholder ?? t("person.placeholder")}
        value={text}
        ref={input}
        onChange={(event) => {
          setText(event.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      {isOpen && (options.length > 0 || text !== "") && (
        <div
          id={`${id}-list`}
          role="listbox"
          aria-label={t("person.suggestions")}
          className="mt-1 overflow-hidden rounded-control border border-line bg-raised p-1"
        >
          {options.map((person, i) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the field handles the keyboard
            // biome-ignore lint/a11y/useFocusableInteractive: the field keeps the focus
            <div
              key={`${person.email} ${person.name}`}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === current}
              // Before the field loses the focus.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(person)}
              onMouseEnter={() => setActive(i)}
              title={formatPerson(person)}
              className={cn(
                "flex items-center gap-2 rounded-row px-2 py-1 text-sm",
                i === current && "bg-selected",
              )}
            >
              {person === written ? (
                <UserPlus className="size-icon shrink-0 text-muted" aria-hidden />
              ) : (
                <Avatar name={person.name} size={20} />
              )}
              <span className="shrink-0">{person.name}</span>
              <span className="min-w-0 truncate text-subtle">{person.email}</span>
            </div>
          ))}
          {options.length === 0 && <p className="px-2 py-1 text-muted text-sm">{t("person.none")}</p>}
        </div>
      )}
    </div>
  );
}
