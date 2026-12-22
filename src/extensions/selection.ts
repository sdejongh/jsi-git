import { useEffect, useRef } from "react";

/**
 * Drops from a selection what is no longer in the list, for example after a deletion, so that the detail
 * says that nothing is selected. A key that was never listed stays: its item may be about to appear.
 */
export function usePruneSelection(
  keys: readonly string[] | undefined,
  selected: readonly string[],
  onChange: (keys: string[]) => void,
): void {
  const seen = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (!keys) return;
    const now = new Set(keys);
    const kept = selected.filter((key) => now.has(key) || !seen.current.has(key));
    seen.current = now;
    if (kept.length < selected.length) onChange(kept);
  }, [keys, selected, onChange]);
}
