import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Mode } from "@/stores/settings";

export const columnIds = ["author", "date", "hash"] as const;
export type ColumnId = (typeof columnIds)[number];

export const columnLimits: Record<ColumnId, { min: number; max: number }> = {
  author: { min: 80, max: 360 },
  date: { min: 44, max: 160 },
  hash: { min: 64, max: 140 },
};

const defaultWidths: Record<Mode, Record<ColumnId, number>> = {
  guided: { author: 170, date: 78, hash: 84 },
  compact: { author: 124, date: 50, hash: 72 },
  visual: { author: 160, date: 66, hash: 78 },
};

interface ColumnState {
  hidden: ColumnId[];
  /** Only the widths the user changed. */
  widths: Partial<Record<ColumnId, number>>;
  toggle: (id: ColumnId) => void;
  resize: (id: ColumnId, width: number) => void;
}

export const useColumns = create<ColumnState>()(
  persist(
    (set) => ({
      hidden: [],
      widths: {},
      toggle: (id) =>
        set(({ hidden }) => ({
          hidden: hidden.includes(id) ? hidden.filter((item) => item !== id) : [...hidden, id],
        })),
      resize: (id, width) =>
        set(({ widths }) => {
          const { min, max } = columnLimits[id];
          return { widths: { ...widths, [id]: Math.round(Math.min(max, Math.max(min, width))) } };
        }),
    }),
    { name: "graph-columns", version: 1 },
  ),
);

export function columnWidth(id: ColumnId, mode: Mode, widths: Partial<Record<ColumnId, number>>): number {
  return widths[id] ?? defaultWidths[mode][id];
}

export interface Layout {
  /** "avatar" keeps only the initials, when the name would take the room of the title. */
  author: "full" | "avatar" | "hidden";
  authorWidth: number;
  /** 0 when not shown. */
  dateWidth: number;
  hashWidth: number;
  /** What is left for badges and titles. */
  message: number;
}

/** A title under this many pixels says too little. */
const readable = 320;
const avatarWidth = 32;

/** Gives up columns, least useful first, until the titles can be read. */
export function fitColumns(
  width: number,
  graph: number,
  mode: Mode,
  { hidden, widths }: Pick<ColumnState, "hidden" | "widths">,
): Layout {
  const size = (id: ColumnId) => (hidden.includes(id) ? 0 : columnWidth(id, mode, widths));
  const layout: Layout = {
    author: hidden.includes("author") ? "hidden" : "full",
    authorWidth: size("author"),
    dateWidth: size("date"),
    hashWidth: size("hash"),
    message: 0,
  };
  const left = () => width - graph - layout.authorWidth - layout.dateWidth - layout.hashWidth;
  if (left() < readable) layout.hashWidth = 0;
  if (left() < readable && layout.author === "full") {
    layout.author = "avatar";
    layout.authorWidth = avatarWidth;
  }
  if (left() < readable - 60) {
    layout.author = "hidden";
    layout.authorWidth = 0;
  }
  if (left() < readable - 120) layout.dateWidth = 0;
  layout.message = Math.max(0, left());
  return layout;
}
