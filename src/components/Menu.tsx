import { Check, ChevronRight } from "lucide-react";
import { ContextMenu as Context, DropdownMenu as Dropdown } from "radix-ui";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "./cn";
import { Kbd } from "./Kbd";
import type { MenuEntry } from "./types";

const contentClass =
  "z-50 max-h-[min(560px,var(--radix-popper-available-height))] min-w-52 max-w-96 animate-[pop-in_110ms_ease-out] overflow-y-auto rounded-panel border border-line bg-raised p-1 shadow-raised outline-none";
const itemClass =
  "flex min-h-control-sm select-none items-center gap-2.5 rounded-row px-2 py-1 text-base outline-none data-[disabled]:opacity-45 data-[highlighted]:bg-selected data-[state=open]:bg-selected compact:gap-2";

/** Dropdown and context menus share the same part names, so one renderer serves both. */
type Parts = typeof Dropdown | typeof Context;

function Entries({ entries, parts }: { entries: readonly MenuEntry[]; parts: Parts }) {
  const { Item, Separator, Label, Sub, SubTrigger, SubContent, Portal } = parts as typeof Dropdown;
  return entries.map((entry) => {
    if (entry.type === "separator") {
      return <Separator key={entry.id} className="-mx-1 my-1 h-px bg-line" />;
    }
    if (entry.type === "label") {
      return (
        <Label key={entry.id} className="truncate px-2 pt-1.5 pb-1 font-medium text-subtle text-xs">
          {entry.label}
        </Label>
      );
    }
    const Icon = entry.icon;
    const content = (
      <>
        <span className="flex w-icon shrink-0 justify-center">
          {entry.checked ? (
            <Check className="size-icon text-accent-text" aria-hidden />
          ) : (
            Icon && (
              <Icon className={cn("size-icon", entry.danger ? "text-danger" : "text-muted")} aria-hidden />
            )
          )}
        </span>
        <span className="wrap-anywhere min-w-0 flex-1 text-pretty">{entry.label}</span>
        {entry.hint && (
          <span className="ml-4 max-w-40 shrink-0 truncate text-sm text-subtle">{entry.hint}</span>
        )}
        {entry.shortcut && <Kbd binding={entry.shortcut} className="ml-4" />}
      </>
    );
    if (entry.children) {
      return (
        <Sub key={entry.id}>
          <SubTrigger disabled={entry.disabled} className={itemClass}>
            {content}
            <ChevronRight className="size-3.5 text-subtle" aria-hidden />
          </SubTrigger>
          <Portal>
            <SubContent className={contentClass} collisionPadding={8}>
              <Entries entries={entry.children} parts={parts} />
            </SubContent>
          </Portal>
        </Sub>
      );
    }
    return (
      <Item
        key={entry.id}
        disabled={entry.disabled}
        onSelect={entry.onSelect}
        aria-current={entry.checked || undefined}
        className={cn(itemClass, entry.danger && "text-danger")}
      >
        {content}
      </Item>
    );
  });
}

export interface MenuProps {
  /** The element that opens the menu; it must accept a ref and props. */
  trigger: ReactNode;
  /** Entries, or a function called when the menu opens. */
  entries: readonly MenuEntry[] | (() => readonly MenuEntry[]);
  align?: "start" | "center" | "end";
  side?: "top" | "right" | "bottom" | "left";
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function Menu({ trigger, entries, align = "start", side = "bottom", open, onOpenChange }: MenuProps) {
  return (
    <Dropdown.Root open={open} onOpenChange={onOpenChange}>
      <Dropdown.Trigger asChild>{trigger}</Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          align={align}
          side={side}
          sideOffset={4}
          collisionPadding={8}
          className={contentClass}
        >
          <LazyEntries entries={entries} parts={Dropdown} />
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

function LazyEntries({
  entries,
  parts,
}: {
  entries: readonly MenuEntry[] | (() => readonly MenuEntry[]);
  parts: Parts;
}) {
  const { t } = useTranslation("components");
  const list = typeof entries === "function" ? entries() : entries;
  if (list.length === 0) return <p className="px-2.5 py-1.5 text-subtle text-sm">{t("noActions")}</p>;
  return <Entries entries={list} parts={parts} />;
}

export interface ContextMenuProps {
  /** The area that reacts to a right click, or to Shift+F10 when it holds the focus. */
  children: ReactNode;
  /** Called when the menu opens. */
  entries: () => readonly MenuEntry[];
  disabled?: boolean;
}

/** For the actions features add to a target type, use <TargetMenu> from "@/extensions". */
export function ContextMenu({ children, entries, disabled }: ContextMenuProps) {
  return (
    <Context.Root>
      <Context.Trigger asChild disabled={disabled}>
        {children}
      </Context.Trigger>
      <Context.Portal>
        <Context.Content collisionPadding={8} className={contentClass}>
          <LazyEntries entries={entries} parts={Context} />
        </Context.Content>
      </Context.Portal>
    </Context.Root>
  );
}
