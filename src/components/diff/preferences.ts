import { useMemo } from "react";
import type { DiffOptions } from "@/bindings/DiffOptions";
import { type DiffPreferences, useSettings } from "@/stores/settings";

/** How the user wants differences shown, remembered with the other interface settings. */
export function useDiffPreferences(): [DiffPreferences, (values: Partial<DiffPreferences>) => void] {
  return [useSettings((state) => state.diff), useSettings((state) => state.setDiff)];
}

/**
 * The options to read a difference with, as chosen in the toolbar. Put them in the query key, and give them
 * back to `<FileDiffView options>`.
 */
export function useDiffOptions(): DiffOptions {
  const whitespace = useSettings((state) => state.diff.whitespace);
  return useMemo(() => ({ whitespace }), [whitespace]);
}
