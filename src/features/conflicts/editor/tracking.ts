import { history, invertedEffects, isolateHistory } from "@codemirror/commands";
import {
  EditorState,
  type Extension,
  StateEffect,
  StateField,
  type Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import type { RegionChoice } from "@/bindings/RegionChoice";
import { type ChoiceType, choiceText, compose, type Pieces, toLf } from "../model/regions";

/** The place of a conflict in the result. While nothing is chosen the range is empty. */
export interface Tracked {
  from: number;
  to: number;
  type: ChoiceType;
}

const setTracked = StateEffect.define<readonly Tracked[]>();

/** Follows the conflicts while the result is edited. Typing inside one turns its choice into "custom". */
export const trackedField = StateField.define<readonly Tracked[]>({
  create: () => [],
  update(value, transaction) {
    // An undone group of changes restores several states: the last one is the oldest.
    const set = transaction.effects.findLast((effect) => effect.is(setTracked));
    if (set) return set.value as readonly Tracked[];
    return transaction.docChanged ? follow(value, transaction) : value;
  },
});

function follow(value: readonly Tracked[], { changes, startState, newDoc }: Transaction): Tracked[] {
  /**
   * An empty conflict is at the same place as the start of the next line. What is typed there belongs to that
   * line, or typing would settle the conflict by surprise. Whole lines that are pasted go to the conflict.
   */
  const takes = (item: Tracked): boolean => {
    if (item.type === "custom") return true;
    let isTaken = false;
    changes.iterChanges((from, to, _fromB, _toB, inserted) => {
      if (from === item.from && to === from && /\S.*\n$/s.test(inserted.toString())) isTaken = true;
    });
    return isTaken;
  };
  let end = 0;
  return value.map((item) => {
    const isOpenEnded = item.to === startState.doc.length || (item.from === item.to && takes(item));
    const from = Math.max(end, changes.mapPos(item.from, -1));
    const to = Math.max(from, changes.mapPos(item.to, isOpenEnded ? 1 : -1));
    end = to;
    if (!changes.touchesRange(item.from, item.to)) return { ...item, from, to };
    let isReplaced = false;
    changes.iterChangedRanges((start, stop) => {
      if (start < item.from && stop > item.to) isReplaced = true;
    });
    const isEdited =
      isReplaced || startState.doc.sliceString(item.from, item.to) !== newDoc.sliceString(from, to);
    return { from, to, type: isEdited ? "custom" : item.type };
  });
}

/** The state of the editor of the result, with undo for both typing and choices. */
export function createResultState(
  doc: string,
  tracked: readonly Tracked[],
  extensions: Extension,
): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      // Only "\n" ends a line, so that a lone "\r" of the file survives.
      EditorState.lineSeparator.of("\n"),
      trackedField.init(() => tracked),
      history(),
      invertedEffects.of((transaction) => {
        const before = transaction.startState.field(trackedField);
        return before === transaction.state.field(trackedField) ? [] : [setTracked.of(before)];
      }),
      extensions,
    ],
  });
}

/** Applies choices to some conflicts, as one step of the undo history. */
export function chooseSpec(
  state: EditorState,
  pieces: Pieces,
  picks: ReadonlyMap<number, RegionChoice>,
): TransactionSpec {
  const changes: { from: number; to: number; insert: string }[] = [];
  let shift = 0;
  const next = state.field(trackedField).map((item, i) => {
    const pick = picks.get(i);
    const conflict = pieces.conflicts[i];
    const from = item.from + shift;
    if (!pick || !conflict) return { ...item, from, to: item.to + shift };
    const insert = choiceText(conflict, pick) ?? "";
    changes.push({ from: item.from, to: item.to, insert });
    shift += insert.length - (item.to - item.from);
    return { from, to: from + insert.length, type: pick.type };
  });
  return { changes, effects: setTracked.of(next), annotations: isolateHistory.of("full") };
}

export function choicesOf(state: EditorState): RegionChoice[] {
  return state
    .field(trackedField)
    .map(({ from, to, type }) =>
      type === "custom" ? { type, text: toLf(state.sliceDoc(from, to)) } : { type },
    );
}

/** The text between conflicts as it is now: one more piece than there are conflicts. */
export function textsOf(state: EditorState): string[] {
  const tracked = state.field(trackedField);
  const starts = [0, ...tracked.map((item) => item.to)];
  const ends = [...tracked.map((item) => item.from), state.doc.length];
  return starts.map((start, i) => state.sliceDoc(start, ends[i]));
}

export type SavePlan =
  | { type: "regions"; choices: RegionChoice[]; text: string; remaining: number }
  | { type: "text"; text: string; remaining: number };

/**
 * How to save the result. Choices are sent as they are when they describe it exactly. When the user also
 * edited the text around the conflicts, only the whole text does.
 */
export function planSave(state: EditorState, pieces: Pieces, raw: readonly string[]): SavePlan {
  const choices = choicesOf(state);
  const isOpen = (choice: RegionChoice) => choice.type === "unresolved";
  const remaining = choices.filter(isOpen).length;
  const texts = textsOf(state);
  const tracked = state.field(trackedField);
  const text = toLf(
    texts
      .map((before, i) => {
        const item = tracked[i];
        const choice = choices[i];
        if (!item || !choice) return before;
        return before + (isOpen(choice) ? (raw[i] ?? "") : state.sliceDoc(item.from, item.to));
      })
      .join(""),
  );
  const expected = compose(
    pieces,
    choices.map((choice, i) => (isOpen(choice) ? { type: "custom", text: raw[i] ?? "" } : choice)),
  );
  return expected === text
    ? { type: "regions", choices, text, remaining }
    : { type: "text", text, remaining };
}
