import { useMemo, useState } from "react";
import type { FileDiff } from "@/bindings/FileDiff";
import { carrySelection, emptyLineSelection, type LineSelection } from "./lineSelection";
import {
  createModel,
  type Gap,
  type LineModel,
  type Revealed,
  type RevealFrom,
  rangeToReveal,
} from "./model";
import type { ContextRange } from "./types";

const noHunks: [] = [];
const nothingRevealed: ReadonlyMap<number, Revealed> = new Map();
const nothingRevealing: ReadonlyMap<number, "busy" | "failed"> = new Map();

interface State {
  diff: FileDiff;
  model: LineModel;
  selection: LineSelection;
  /** The selection was dropped because the lines are not there any more. */
  dropped: boolean;
  revealed: ReadonlyMap<number, Revealed>;
  revealing: ReadonlyMap<number, "busy" | "failed">;
}

/** What the user selected and revealed in a difference, kept only as long as it still makes sense. */
export function useDiffState(
  diff: FileDiff,
  readContext: ((range: ContextRange) => Promise<readonly string[]>) | undefined,
) {
  const model = useMemo(
    () => createModel(diff.content.type === "text" ? diff.content.hunks : noHunks),
    [diff],
  );
  const [stored, setStored] = useState<State>(() => ({
    diff,
    model,
    selection: emptyLineSelection,
    dropped: false,
    revealed: nothingRevealed,
    revealing: nothingRevealing,
  }));
  let state = stored;
  if (stored.diff !== diff) {
    const selection = carrySelection(stored, { diff, model });
    const isSame = stored.diff.path === diff.path && stored.diff.fingerprint === diff.fingerprint;
    state = {
      diff,
      model,
      selection,
      dropped: stored.selection.ids.size > 0 && selection.ids.size === 0,
      revealed: isSame ? stored.revealed : nothingRevealed,
      revealing: nothingRevealing,
    };
    // Adjusts the state during rendering, so that the old selection is never shown on the new lines.
    setStored(state);
  }

  const reveal = async (gap: Gap, from: RevealFrom) => {
    if (!readContext || state.revealing.get(gap.index) === "busy") return;
    /** Ignores an answer that arrives after the difference changed. */
    const update = (change: (current: State) => Partial<State>) =>
      setStored((current) => (current.diff === diff ? { ...current, ...change(current) } : current));
    const mark = (value: "busy" | "failed" | undefined) =>
      update(({ revealing }) => {
        const next = new Map(revealing);
        if (value) next.set(gap.index, value);
        else next.delete(gap.index);
        return { revealing: next };
      });
    const range = rangeToReveal(gap, state.revealed.get(gap.index), from);
    if (range.count <= 0) return;
    mark("busy");
    try {
      const lines = (await readContext(range)).slice(0, range.count);
      update(({ revealed }) => {
        const { top, bottom } = revealed.get(gap.index) ?? { top: [], bottom: [] };
        return {
          revealed: new Map(revealed).set(gap.index, {
            top: from === "bottom" ? top : [...top, ...lines],
            bottom: from === "bottom" ? [...lines, ...bottom] : bottom,
            ended: gap.count === null && lines.length < range.count,
          }),
        };
      });
      mark(undefined);
    } catch {
      mark("failed");
    }
  };

  return {
    ...state,
    reveal,
    select: (selection: LineSelection) =>
      setStored((current) => (current.diff === diff ? { ...current, selection, dropped: false } : current)),
  };
}
