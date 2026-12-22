import { Tabs as Primitive } from "radix-ui";
import type { ReactNode } from "react";
import { CountBadge } from "./Badge";
import { cn } from "./cn";
import type { IconType } from "./types";

export interface TabItem {
  value: string;
  label: string;
  icon?: IconType;
  count?: number;
  content: ReactNode;
}

export interface TabsProps {
  items: readonly TabItem[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** Names the set of tabs for screen readers. */
  label: string;
  className?: string;
}

/** Tabs inside a view or dialog. Repository tabs are part of the shell. */
export function Tabs({ items, value, defaultValue, onValueChange, label, className }: TabsProps) {
  return (
    <Primitive.Root
      value={value}
      defaultValue={defaultValue ?? items[0]?.value}
      onValueChange={onValueChange}
      className={cn("flex min-h-0 flex-1 flex-col", className)}
    >
      <Primitive.List
        aria-label={label}
        className="flex shrink-0 gap-1 overflow-x-auto border-line border-b px-pad scroll-hidden"
      >
        {items.map(({ value: tab, label: text, icon: Icon, count }) => (
          <Primitive.Trigger
            key={tab}
            value={tab}
            className="-mb-px flex h-control items-center gap-1.5 whitespace-nowrap border-transparent border-b-2 px-2 text-muted text-sm hover:text-fg focus-visible:-outline-offset-2 data-[state=active]:border-accent data-[state=active]:font-medium data-[state=active]:text-fg"
          >
            {Icon && <Icon className="size-icon" aria-hidden />}
            {text}
            {count !== undefined && count > 0 && <CountBadge count={count} />}
          </Primitive.Trigger>
        ))}
      </Primitive.List>
      {items.map(({ value: tab, content }) => (
        <Primitive.Content key={tab} value={tab} className="min-h-0 flex-1 overflow-auto outline-none">
          {content}
        </Primitive.Content>
      ))}
    </Primitive.Root>
  );
}
