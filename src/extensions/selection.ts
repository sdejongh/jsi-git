import { useEffect, useRef } from "react";
import type { RepoId } from "@/ipc/types";
import { useViewSelection, useWorkspace } from "@/stores/workspace";

/**
 * Drops from the selection of a view what is no longer in its list, for example after a deletion, so that
 * the detail says that nothing is selected. A key that was never listed stays: its item may be about to
 * appear.
 */
export function usePruneSelection(repoId: RepoId, viewId: string, keys: readonly string[] | undefined): void {
  const [selected, onChange] = useViewSelection(repoId, viewId);
  const seen = useRef<ReadonlySet<string>>(new Set());
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new selection must be looked at too
  useEffect(() => {
    if (!keys) return;
    const now = new Set(keys);
    // Not the one of this render: another effect may just have selected a new item.
    const current = useWorkspace.getState().selections[`${repoId}/${viewId}`] ?? [];
    const kept = current.filter((key) => now.has(key) || !seen.current.has(key));
    seen.current = now;
    if (kept.length < current.length) onChange(kept);
  }, [keys, selected, onChange, repoId, viewId]);
}
