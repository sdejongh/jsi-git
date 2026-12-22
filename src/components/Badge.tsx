import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "./cn";
import type { IconType } from "./types";

export type Tone = "neutral" | "accent" | "added" | "removed" | "modified" | "renamed" | "conflict";

export const toneClass: Record<Tone, string> = {
  neutral: "bg-sunken text-muted",
  accent: "bg-accent-soft text-accent-text",
  added: "bg-added-soft text-added",
  removed: "bg-removed-soft text-removed",
  modified: "bg-modified-soft text-modified",
  renamed: "bg-renamed-soft text-renamed",
  conflict: "bg-conflict-soft text-conflict",
};

export interface BadgeProps {
  tone?: Tone;
  icon?: IconType;
  children: ReactNode;
  title?: string;
  className?: string;
}

/** Colour repeats what the text or icon says; it never says it alone. */
export function Badge({ tone = "neutral", icon: Icon, children, title, className }: BadgeProps) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex max-w-full shrink-0 items-center gap-1 rounded-[5px] px-1.5 py-px font-medium text-xs",
        toneClass[tone],
        className,
      )}
    >
      {Icon && <Icon className="size-3 shrink-0" aria-hidden />}
      <span className="truncate">{children}</span>
    </span>
  );
}

export function CountBadge({
  count,
  tone = "neutral",
  className,
}: {
  count: number;
  tone?: Tone;
  className?: string;
}) {
  const { i18n } = useTranslation();
  return (
    <span
      className={cn(
        "tabular inline-flex h-[1.5em] min-w-[1.5em] shrink-0 items-center justify-center rounded-full px-1.5 font-medium text-xs",
        toneClass[tone],
        className,
      )}
    >
      {count > 9999 ? "9999+" : count.toLocaleString(i18n.language)}
    </span>
  );
}
