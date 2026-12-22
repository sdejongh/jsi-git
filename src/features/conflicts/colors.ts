import type { CSSProperties } from "react";
import type { Mode } from "@/stores/settings";
import type { Side } from "./model/sides";

/** The two colours of the sides. Visual borrows them from the branches of the graph. */
const base: Record<Mode, Record<Side, { ink: string; soft: string }>> = {
  guided: {
    ours: { ink: "var(--accent-text)", soft: "var(--accent-soft)" },
    theirs: { ink: "var(--renamed)", soft: "var(--renamed-soft)" },
  },
  compact: {
    ours: { ink: "var(--accent-text)", soft: "var(--accent-soft)" },
    theirs: { ink: "var(--renamed)", soft: "var(--renamed-soft)" },
  },
  visual: {
    ours: { ink: "var(--lane-1)", soft: "color-mix(in oklch, var(--lane-1) 14%, var(--surface))" },
    theirs: { ink: "var(--lane-4)", soft: "color-mix(in oklch, var(--lane-4) 14%, var(--surface))" },
  },
};

/** CSS variables for one mode, set once around the view and read by the panes and the cards. */
export function sideColors(mode: Mode): CSSProperties {
  const { ours, theirs } = base[mode];
  const word = ({ ink, soft }: { ink: string; soft: string }) => `color-mix(in oklch, ${ink} 26%, ${soft})`;
  return {
    "--side-ours": ours.ink,
    "--side-ours-soft": ours.soft,
    "--side-ours-word": word(ours),
    "--side-theirs": theirs.ink,
    "--side-theirs-soft": theirs.soft,
    "--side-theirs-word": word(theirs),
  } as CSSProperties;
}

/** Classes for a surface that belongs to a side. Text on it keeps the ordinary colours. */
export const sideClass: Record<Side, { soft: string; ink: string; border: string; word: string }> = {
  ours: {
    soft: "bg-(--side-ours-soft)",
    ink: "text-(--side-ours)",
    border: "border-(--side-ours)",
    word: "bg-(--side-ours-word)",
  },
  theirs: {
    soft: "bg-(--side-theirs-soft)",
    ink: "text-(--side-theirs)",
    border: "border-(--side-theirs)",
    word: "bg-(--side-theirs-word)",
  },
};
