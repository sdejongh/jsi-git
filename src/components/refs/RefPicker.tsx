import { Cloud, GitBranch, type LucideIcon, Tag } from "lucide-react";
import { Popover } from "radix-ui";
import { type KeyboardEvent, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RepoId } from "@/ipc/types";
import { cn } from "../cn";
import { Input } from "../Input";
import { RelativeTime } from "../Text";
import { type PickableRef, useRefs } from "./refs";

export const refIcons: Record<PickableRef["kind"], LucideIcon> = {
  local: GitBranch,
  remote: Cloud,
  tag: Tag,
};

export interface RefPickerProps {
  repoId: RepoId;
  /** What is typed: the name of a ref, or any revision when `free`. */
  value: string;
  onChange: (value: string) => void;
  /** Called when a ref is chosen from the list. */
  onPick?: (ref: PickableRef) => void;
  filter?: (ref: PickableRef) => boolean;
  placeholder?: string;
  /** Needed outside a <Field>. */
  label?: string;
  disabled?: boolean;
  className?: string;
}

const limit = 60;

/** A text field that suggests branches and tags. Anything else git understands can be typed too. */
export function RefPicker({
  repoId,
  value,
  onChange,
  onPick,
  filter,
  placeholder,
  label,
  disabled,
  className,
}: RefPickerProps) {
  const { t } = useTranslation("components");
  const listId = useId();
  const refs = useRefs(repoId);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  // The list shows everything until something is typed, even when the field already holds a name.
  const [typed, setTyped] = useState(false);
  const shown = useMemo(() => {
    const words = typed ? value.toLocaleLowerCase().split(/\s+/).filter(Boolean) : [];
    return refs
      .filter((ref) => filter?.(ref) ?? true)
      .filter(({ name }) => words.every((word) => name.toLocaleLowerCase().includes(word)))
      .slice(0, limit);
  }, [refs, filter, value, typed]);
  const visible = open && shown.length > 0;

  const show = () => {
    setTyped(false);
    setActive(
      Math.max(
        0,
        shown.findIndex((ref) => ref.name === value),
      ),
    );
    setOpen(true);
  };
  const pick = (ref: PickableRef) => {
    onChange(ref.name);
    onPick?.(ref);
    setOpen(false);
  };
  const move = (index: number) => {
    const next = Math.min(shown.length - 1, Math.max(0, index));
    setActive(next);
    document.getElementById(`${listId}-${next}`)?.scrollIntoView?.({ block: "nearest" });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!visible) show();
      else move(active + (event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Enter" && visible) {
      const ref = shown[active];
      if (!ref) return;
      event.preventDefault();
      pick(ref);
    } else if (event.key === "Escape" && visible) {
      // Closes the list, not the dialog around it.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  };

  return (
    <Popover.Root open={visible} onOpenChange={setOpen}>
      <Popover.Anchor asChild>
        <Input
          mono
          role="combobox"
          aria-label={label}
          aria-expanded={visible}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={visible ? `${listId}-${active}` : undefined}
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          className={className}
          onChange={(event) => {
            setTyped(true);
            setActive(0);
            setOpen(true);
            onChange(event.target.value);
          }}
          onMouseDown={() => !visible && show()}
          onKeyDown={onKeyDown}
          onBlur={() => setOpen(false)}
        />
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          className="z-50 w-(--radix-popover-trigger-width) min-w-64 overflow-hidden rounded-panel border border-line bg-raised shadow-raised outline-none"
        >
          <div
            id={listId}
            role="listbox"
            aria-label={label ?? t("refs.label")}
            className="max-h-64 overflow-y-auto p-1"
          >
            {shown.map((ref, i) => {
              const Icon = refIcons[ref.kind];
              return (
                // biome-ignore lint/a11y/useKeyWithClickEvents: the field handles the keyboard
                // biome-ignore lint/a11y/useFocusableInteractive: the focus stays in the field
                <div
                  key={ref.fullName}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === active}
                  // Keeps the focus in the field.
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseMove={() => setActive(i)}
                  onClick={() => pick(ref)}
                  className={cn(
                    "flex min-h-control-sm items-center gap-2.5 rounded-row px-2 py-0.5",
                    i === active && "bg-selected",
                  )}
                >
                  <Icon className="size-icon shrink-0 text-subtle" aria-hidden />
                  <span className="sr-only">{t(`refs.${ref.kind}`)}</span>
                  <span className="min-w-0 flex-1 truncate">{ref.name}</span>
                  {ref.time !== null && (
                    <RelativeTime value={ref.time * 1000} short className="text-sm text-subtle" />
                  )}
                </div>
              );
            })}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
