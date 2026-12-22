import type { EditorView } from "@codemirror/view";
import { useCallback, useEffect, useMemo, useState } from "react";
import { align, lineCount, type PaneLayout } from "./panes";
import type { ConflictSession, SessionView } from "./session";
import { textsOf } from "./tracking";

/** Where the panes stand: the conflict on screen, and the lines to add to keep them side by side. */
export function usePaneLayout(
  session: ConflictSession,
  { tracked, active }: SessionView,
  isAligned: boolean,
): PaneLayout {
  const { texts, conflicts } = session.pieces;
  const doc = session.state.doc;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `doc` stands for the content of the state
  const alignment = useMemo(() => {
    if (!isAligned) return null;
    const own = texts.map(lineCount);
    return align([
      { texts: own, conflicts: conflicts.map((conflict) => lineCount(conflict.ours)) },
      { texts: own, conflicts: conflicts.map((conflict) => lineCount(conflict.theirs)) },
      {
        texts: textsOf(session.state).map(lineCount),
        conflicts: tracked.map(({ from, to }) => lineCount(session.state.sliceDoc(from, to))),
      },
    ]);
  }, [isAligned, texts, conflicts, tracked, doc]);
  return useMemo(() => ({ active, alignment }), [active, alignment]);
}

type Slot = "ours" | "theirs" | "result";

/** Scrolls several editors together. Their lines are at the same height, so the position is the same. */
export function useSyncedScroll(): Record<Slot, (view: EditorView | null) => void> {
  const [views, setViews] = useState<Partial<Record<Slot, EditorView | null>>>({});
  const register = useCallback(
    (slot: Slot) => (view: EditorView | null) => setViews((before) => ({ ...before, [slot]: view })),
    [],
  );
  useEffect(() => {
    const scrollers = Object.values(views).flatMap((view) => (view ? [view.scrollDOM] : []));
    if (scrollers.length < 2) return;
    // The one the user scrolls leads. The others answer with scroll events of their own, to be ignored.
    let leader: HTMLElement | null = null;
    let release: ReturnType<typeof setTimeout> | undefined;
    const onScroll = (event: Event) => {
      const source = event.currentTarget as HTMLElement;
      if (leader && leader !== source) return;
      leader = source;
      clearTimeout(release);
      release = setTimeout(() => {
        leader = null;
      }, 120);
      for (const other of scrollers) {
        if (other === source) continue;
        other.scrollTop = source.scrollTop;
        other.scrollLeft = source.scrollLeft;
      }
    };
    for (const scroller of scrollers) scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      clearTimeout(release);
      for (const scroller of scrollers) scroller.removeEventListener("scroll", onScroll);
    };
  }, [views]);
  return useMemo(
    () => ({ ours: register("ours"), theirs: register("theirs"), result: register("result") }),
    [register],
  );
}
