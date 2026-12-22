import { useMemo } from "react";
import type { DiffOptions } from "@/bindings/DiffOptions";
import type { WhitespaceMode } from "@/bindings/WhitespaceMode";
import { useSettings } from "@/stores/settings";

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

const defaults: DiffPreferences = {
  view: "unified",
  wrap: true,
  showWhitespace: false,
  syntaxColours: true,
  tabSize: 4,
  whitespace: "show",
  imageComparison: "sideBySide",
};

const name = "diff";
type Stored = Partial<DiffPreferences> | undefined;
// A preference added since it was saved is missing: it keeps its default.
const complete = (stored: Stored): DiffPreferences => ({ ...defaults, ...stored });

export const getDiffPreferences = (): DiffPreferences =>
  complete(useSettings.getState().views[name] as Stored);

export function setDiffPreferences(values: Partial<DiffPreferences>): void {
  const { views, set } = useSettings.getState();
  set({ views: { ...views, [name]: { ...getDiffPreferences(), ...values } } });
}

/** How the user wants differences shown, remembered with the other interface settings. */
export function useDiffPreferences(): [DiffPreferences, (values: Partial<DiffPreferences>) => void] {
  const stored = useSettings((state) => state.views[name]) as Stored;
  return [useMemo(() => complete(stored), [stored]), setDiffPreferences];
}

/**
 * The options to read a difference with, as chosen in the toolbar. Put them in the query key, and give them
 * back to `<FileDiffView options>`.
 */
export function useDiffOptions(): DiffOptions {
  const [{ whitespace }] = useDiffPreferences();
  return useMemo(() => ({ whitespace }), [whitespace]);
}
