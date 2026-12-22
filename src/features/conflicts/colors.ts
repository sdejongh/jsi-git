import type { CSSProperties } from "react";
import type { Mode } from "@/stores/settings";
import type { Side } from "./model/sides";

// "oklab" keeps the hue of the colour; "oklch" would turn it towards that of the surface.
const soft = (color: string) => `color-mix(in oklab, ${color} 12%, var(--surface))`;
const blue = "color-mix(in oklab, var(--lane-2) 75%, var(--fg))";

/** The two colours of the sides. Visual borrows them from the branches of the graph. */
const base: Record<Mode, Record<Side, { ink: string; soft: string }>> = {
  guided: {
    ours: { ink: "var(--accent-text)", soft: "var(--accent-soft)" },
    theirs: { ink: "var(--renamed)", soft: "var(--renamed-soft)" },
  },
  // The accent of Compact is grey, which would look like ordinary lines.
  compact: {
    ours: { ink: blue, soft: soft("var(--lane-2)") },
    theirs: { ink: "var(--renamed)", soft: "var(--renamed-soft)" },
  },
  visual: {
    ours: { ink: "var(--lane-1)", soft: soft("var(--lane-1)") },
    theirs: { ink: "var(--lane-4)", soft: soft("var(--lane-4)") },
  },
};

/** CSS variables for one mode, set once around the view and read by the panes and the cards. */
export function sideColors(mode: Mode): CSSProperties {
  const { ours, theirs } = base[mode];
  const word = (side: { ink: string; soft: string }) => `color-mix(in oklab, ${side.ink} 26%, ${side.soft})`;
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
