import { useMemo } from "react";
import type { DiffOptions } from "@/bindings/DiffOptions";
import type { WhitespaceMode } from "@/bindings/WhitespaceMode";
import { createPreferences } from "@/stores/settings";

export type ImageComparison = "sideBySide" | "swipe" | "onion" | "difference";

/** How differences are shown, everywhere in the application. */
export interface DiffPreferences {
  view: "unified" | "split";
  /** Long lines continue on the next one, instead of scrolling sideways. */
  wrap: boolean;
  /** Marks spaces, tabs and line endings. */
  showWhitespace: boolean;
  syntaxColours: boolean;
  tabSize: 2 | 4 | 8;
  /** Which changes of spaces git leaves out. Lines can only be staged one by one with "show". */
  whitespace: WhitespaceMode;
  imageComparison: ImageComparison;
}

const preferences = createPreferences<DiffPreferences>("diff", {
  view: "unified",
  wrap: true,
  showWhitespace: false,
  syntaxColours: true,
  tabSize: 4,
  whitespace: "show",
  imageComparison: "sideBySide",
});

export const getDiffPreferences = preferences.get;
export const setDiffPreferences = preferences.set;
/** How the user wants differences shown, remembered with the other interface settings. */
export const useDiffPreferences = (): [DiffPreferences, typeof setDiffPreferences] => [
  preferences.use(),
  setDiffPreferences,
];

/**
 * The options to read a difference with, as chosen in the toolbar. Put them in the query key, and give them
 * back to `<FileDiffView options>`.
 */
export function useDiffOptions(): DiffOptions {
  const [{ whitespace }] = useDiffPreferences();
  return useMemo(() => ({ whitespace }), [whitespace]);
}
