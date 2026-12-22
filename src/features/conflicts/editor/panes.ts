import { defaultKeymap, historyKeymap } from "@codemirror/commands";
import { EditorState, type Extension, Prec, type Range, StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  WidgetType,
} from "@codemirror/view";
import { codeTheme } from "@/components/CodeView";
import { type ChoiceType, type Pieces, toLf } from "../model/regions";
import type { Side } from "../model/sides";
import type { ActiveEditor } from "../store";
import { runEditorKey } from "./shortcuts";
import { type Tracked, trackedField } from "./tracking";
import { sideChanges } from "./words";

/** Pixels taken by the bar above each conflict, the same in all panes so that lines stay aligned. */
export const barHeight = { guided: 30, compact: 22, visual: 28 } as const;

const lineHeight = 1.55;

/** How many lines a text takes. The last one counts even without a line break. */
export function lineCount(text: string): number {
  const breaks = text.split("\n").length - 1;
  return text === "" || text.endsWith("\n") ? breaks : breaks + 1;
}

/**
 * The height of each piece of the file, in lines, as the tallest of the panes: text, conflict, text...
 * Shorter panes are filled so that the same place is at the same height everywhere.
 */
export interface Alignment {
  texts: number[];
  conflicts: number[];
}

export function align(columns: readonly { texts: number[]; conflicts: number[] }[]): Alignment {
  const tallest = (kind: "texts" | "conflicts") =>
    (columns[0]?.[kind] ?? []).map((_, i) => Math.max(...columns.map((column) => column[kind][i] ?? 0)));
  // An empty conflict still shows a line that says so.
  return { texts: tallest("texts"), conflicts: tallest("conflicts").map((lines) => Math.max(1, lines)) };
}

/* ----------------------------------------------------------------- widgets */

interface BarButton {
  text: string;
  label: string;
  pressed: boolean;
}

interface Bar {
  index: number;
  height: number;
  className: string;
  title: string;
  button: BarButton | null;
}

/** The bar above a conflict: its number, what is chosen, and in side panes the button to keep the side. */
class BarWidget extends WidgetType {
  readonly bar: Bar;
  constructor(bar: Bar) {
    super();
    this.bar = bar;
  }
  override eq(other: BarWidget) {
    return JSON.stringify(this.bar) === JSON.stringify(other.bar);
  }
  override get estimatedHeight() {
    return this.bar.height;
  }
  override ignoreEvent() {
    return false;
  }
  override toDOM() {
    const { index, height, className, title, button } = this.bar;
    const bar = document.createElement("div");
    bar.className = `cm-conflict-bar ${className}`;
    bar.style.height = `${height}px`;
    bar.dataset.conflict = String(index);
    // Stays in sight when a long line is scrolled sideways.
    const inner = bar.appendChild(document.createElement("div"));
    const number = inner.appendChild(document.createElement("span"));
    number.className = "cm-conflict-number";
    number.textContent = String(index + 1);
    if (title) {
      const text = inner.appendChild(document.createElement("span"));
      text.className = "cm-conflict-title";
      text.textContent = title;
    }
    if (button) {
      const element = inner.appendChild(document.createElement("button"));
      element.type = "button";
      element.textContent = button.text;
      element.setAttribute("aria-label", button.label);
      element.setAttribute("aria-pressed", String(button.pressed));
      element.dataset.keep = "";
    }
    return bar;
  }
}

/** Empty space that keeps panes aligned, or says why a conflict has no line here. */
class FillerWidget extends WidgetType {
  readonly lines: number;
  readonly text: string;
  readonly className: string;
  readonly index: number;
  constructor(lines: number, index = -1, text = "", className = "") {
    super();
    this.lines = lines;
    this.index = index;
    this.text = text;
    this.className = className;
  }
  override eq(other: FillerWidget) {
    return (
      this.lines === other.lines &&
      this.text === other.text &&
      this.className === other.className &&
      this.index === other.index
    );
  }
  override get estimatedHeight() {
    return this.lines * 20;
  }
  override ignoreEvent() {
    return false;
  }
  override toDOM() {
    const filler = document.createElement("div");
    filler.className = `cm-conflict-filler ${this.className}`;
    filler.style.height = `${this.lines * lineHeight}em`;
    if (this.index >= 0) filler.dataset.conflict = String(this.index);
    if (this.text) {
      const text = filler.appendChild(document.createElement("span"));
      text.textContent = this.text;
    }
    return filler;
  }
}

/** Puts a block before the line that starts at `position`, or under the last line of the file. */
function block(state: EditorState, position: number, widget: WidgetType, order: number): Range<Decoration> {
  const isLineStart = state.doc.lineAt(position).from === position;
  return Decoration.widget({ widget, block: true, side: isLineStart ? order - 100 : order }).range(position);
}

/* -------------------------------------------------------------- decorations */

interface Piece {
  from: number;
  to: number;
  className: string;
  bar: Omit<Bar, "index" | "height" | "className">;
  /** Shown when there is no line. */
  emptyText: string;
}

function decorate(
  state: EditorState,
  pieces: readonly Piece[],
  options: { active: number; alignment: Alignment | null; barHeight: number },
): DecorationSet {
  const { active, alignment } = options;
  const ranges: Range<Decoration>[] = [];
  let order = 0;
  const lines = (from: number, to: number) => lineCount(state.sliceDoc(from, to));
  const fill = (position: number, count: number, ...rest: [number?, string?, string?]) => {
    if (count > 0) ranges.push(block(state, position, new FillerWidget(count, ...rest), order++));
  };
  let start = 0;
  for (const [index, piece] of pieces.entries()) {
    const { from, to, bar, emptyText } = piece;
    if (alignment) fill(from, (alignment.texts[index] ?? 0) - lines(start, from));
    const className = `${piece.className}${index === active ? " cm-conflict-active" : ""}`;
    ranges.push(
      block(state, from, new BarWidget({ ...bar, index, height: options.barHeight, className }), order++),
    );
    const own = lines(from, to);
    if (own > 0) {
      const line = Decoration.line({ class: `cm-conflict-line ${className}` });
      for (let at = from; at < to; at = state.doc.lineAt(at).to + 1) {
        ranges.push(line.range(state.doc.lineAt(at).from));
      }
    }
    const height = alignment?.conflicts[index] ?? 1;
    fill(
      to,
      alignment ? height - own : own === 0 ? 1 : 0,
      index,
      own === 0 ? emptyText : "",
      `cm-conflict-in ${own === 0 ? "cm-conflict-empty " : ""}${className}`,
    );
    start = to;
  }
  if (alignment) {
    fill(state.doc.length, (alignment.texts[pieces.length] ?? 0) - lines(start, state.doc.length));
  }
  return Decoration.set(ranges, true);
}

/** The conflict under the pointer, and whether its "Keep" button was used. */
function onConflictClick(run: (index: number, isKeep: boolean) => void): Extension {
  return EditorView.domEventHandlers({
    mousedown(event) {
      const target = event.target as HTMLElement;
      // The button takes the focus itself, and must not move the selection of the text.
      return target.closest("[data-keep]") !== null;
    },
    click(event) {
      const target = event.target as HTMLElement;
      const conflict = target.closest<HTMLElement>("[data-conflict]");
      if (!conflict) return false;
      run(Number(conflict.dataset.conflict), target.closest("[data-keep]") !== null);
      return true;
    },
  });
}

/* ------------------------------------------------------------------- result */

export interface ResultLabels {
  aria: string;
  status: (type: ChoiceType) => string;
  empty: (type: ChoiceType) => string;
}

export interface ResultOptions {
  labels: ResultLabels;
  barHeight: number;
  /** Keys that must also work while typing. */
  editor: Pick<ActiveEditor, "choose" | "move" | "finish">;
  onActivate: (index: number) => void;
}

/** What changes often in a pane, sent to it as an effect. */
export interface PaneLayout {
  active: number;
  alignment: Alignment | null;
}

export const setLayout = StateEffect.define<PaneLayout>();

const layoutField = StateField.define<PaneLayout>({
  create: () => ({ active: 0, alignment: null }),
  update: (value, { effects }) => effects.findLast((effect) => effect.is(setLayout))?.value ?? value,
});

export function resultExtensions({
  labels,
  barHeight: height,
  editor,
  onActivate,
}: ResultOptions): Extension {
  return [
    Prec.highest(EditorView.domEventHandlers({ keydown: (event) => runEditorKey(event, editor) })),
    keymap.of([...historyKeymap, ...defaultKeymap]),
    lineNumbers(),
    highlightSpecialChars(),
    codeTheme,
    paneTheme,
    EditorView.clipboardInputFilter.of(toLf),
    EditorView.contentAttributes.of({ "aria-label": labels.aria, spellcheck: "false" }),
    layoutField,
    EditorView.decorations.compute([trackedField, layoutField, "doc"], (state) => {
      const { active, alignment } = state.field(layoutField);
      const pieces = state.field(trackedField).map(
        ({ from, to, type }: Tracked): Piece => ({
          from,
          to,
          className: `cm-result cm-result-${type}`,
          bar: { title: labels.status(type), button: null },
          emptyText: labels.empty(type),
        }),
      );
      return decorate(state, pieces, { active, alignment, barHeight: height });
    }),
    onConflictClick(onActivate),
  ];
}

/* -------------------------------------------------------------------- sides */

export interface SideLabels {
  aria: string;
  title: string;
  keep: string;
  kept: string;
  /** "Keep main, conflict 2". */
  keepLabel: (index: number) => string;
  empty: string;
}

const kept = StateEffect.define<readonly boolean[]>();
const keptField = StateField.define<readonly boolean[]>({
  create: () => [],
  update: (value, { effects }) => effects.findLast((effect) => effect.is(kept))?.value ?? value,
});
export const setKept = (value: readonly boolean[]) => kept.of(value);

/** Whether a choice includes the lines of a side. */
export function includesSide(type: ChoiceType, side: Side): boolean {
  return type === side || type === "oursThenTheirs" || type === "theirsThenOurs";
}

/** A read-only pane with the file as it is with every conflict taken from one side. */
export function createSideState(
  pieces: Pieces,
  side: Side,
  options: {
    labels: SideLabels;
    barHeight: number;
    onKeep: (index: number) => void;
    onActivate: (index: number) => void;
  },
): EditorState {
  const { labels } = options;
  const places: { from: number; to: number }[] = [];
  const words: Range<Decoration>[] = [];
  const mark = Decoration.mark({ class: `cm-word-${side}` });
  let doc = pieces.texts[0] ?? "";
  for (const [i, conflict] of pieces.conflicts.entries()) {
    const from = doc.length;
    doc += conflict[side];
    places.push({ from, to: doc.length });
    for (const range of sideChanges(conflict, side)) {
      words.push(mark.range(from + range.from, from + range.to));
    }
    doc += pieces.texts[i + 1] ?? "";
  }
  return EditorState.create({
    doc,
    extensions: [
      EditorState.lineSeparator.of("\n"),
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      EditorView.contentAttributes.of({ "aria-label": labels.aria, tabindex: "0" }),
      highlightSpecialChars(),
      codeTheme,
      paneTheme,
      layoutField,
      keptField,
      EditorView.decorations.of(Decoration.set(words)),
      EditorView.decorations.compute([layoutField, keptField], (state) => {
        const { active, alignment } = state.field(layoutField);
        const chosen = state.field(keptField);
        const list = places.map(({ from, to }, index): Piece => {
          const pressed = chosen[index] ?? false;
          return {
            from,
            to,
            className: `cm-side-${side}${pressed ? " cm-side-kept" : ""}`,
            bar: {
              title: labels.title,
              button: { text: pressed ? labels.kept : labels.keep, label: labels.keepLabel(index), pressed },
            },
            emptyText: labels.empty,
          };
        });
        return decorate(state, list, { active, alignment, barHeight: options.barHeight });
      }),
      onConflictClick((index, isKeep) => (isKeep ? options.onKeep(index) : options.onActivate(index))),
    ],
  });
}

/* -------------------------------------------------------------------- theme */

const sans = "var(--font-sans)";

/** Colours come from the --side-* variables, set for the mode by the view (see colors.ts). */
const paneTheme: Extension = EditorView.theme({
  ".cm-content": { padding: "0" },
  ".cm-line": { padding: "0 12px 0 10px" },
  ".cm-conflict-bar": {
    boxSizing: "border-box",
    fontFamily: sans,
    fontSize: "var(--fs-xs)",
    color: "var(--fg-muted)",
    userSelect: "none",
    whiteSpace: "nowrap",
    borderTop: "1px solid var(--line)",
    boxShadow: "inset 3px 0 0 transparent",
  },
  ".cm-conflict-bar > div": {
    position: "sticky",
    left: "0",
    display: "flex",
    alignItems: "center",
    gap: "8px",
    width: "max-content",
    height: "100%",
    padding: "0 8px 0 10px",
  },
  // Clear of the line numbers, which do not scroll.
  ".cm-result.cm-conflict-bar > div": { left: "3.5em" },
  ".cm-conflict-number": {
    minWidth: "1.6em",
    padding: "0 4px",
    borderRadius: "999px",
    textAlign: "center",
    fontWeight: "600",
    fontVariantNumeric: "tabular-nums",
    backgroundColor: "var(--surface)",
    color: "var(--fg)",
    border: "1px solid var(--line-control)",
    lineHeight: "1.35",
  },
  ".cm-conflict-bar button": {
    flex: "none",
    height: "calc(100% - 4px)",
    minWidth: "24px",
    padding: "0 9px",
    border: "1px solid var(--line-control)",
    borderRadius: "calc(var(--r-control) - 1px)",
    backgroundColor: "var(--raised)",
    color: "var(--fg)",
    fontFamily: "inherit",
    fontSize: "inherit",
    fontWeight: "600",
  },
  ".cm-conflict-bar button:hover": { backgroundColor: "var(--hover)" },
  ".cm-conflict-filler": {
    boxSizing: "border-box",
    fontFamily: sans,
    color: "var(--fg-muted)",
    backgroundImage:
      "repeating-linear-gradient(-45deg, transparent 0 5px, color-mix(in oklch, var(--fg-subtle) 13%, transparent) 5px 6px)",
    userSelect: "none",
    overflow: "hidden",
  },
  ".cm-conflict-filler span": {
    display: "inline-block",
    maxWidth: "100%",
    padding: "0 8px 0 10px",
    backgroundColor: "var(--surface)",
    fontStyle: "italic",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  ".cm-side-ours": { backgroundColor: "var(--side-ours-soft)" },
  ".cm-side-theirs": { backgroundColor: "var(--side-theirs-soft)" },
  ".cm-word-ours": { backgroundColor: "var(--side-ours-word)", borderRadius: "2px" },
  ".cm-word-theirs": { backgroundColor: "var(--side-theirs-word)", borderRadius: "2px" },
  ".cm-result": { backgroundColor: "var(--sunken)" },
  ".cm-result-unresolved": { backgroundColor: "var(--conflict-soft)" },
  ".cm-result-unresolved .cm-conflict-title": { color: "var(--conflict)", fontWeight: "600" },
  ".cm-result-ours": { backgroundColor: "var(--side-ours-soft)" },
  ".cm-result-theirs": { backgroundColor: "var(--side-theirs-soft)" },
  ".cm-conflict-active": { boxShadow: "inset 3px 0 0 var(--focus)" },
  ".cm-conflict-bar.cm-conflict-active": { color: "var(--fg)", borderTopColor: "var(--focus)" },
  ".cm-side-kept button": {
    backgroundColor: "var(--accent)",
    borderColor: "var(--accent)",
    color: "var(--accent-fg)",
  },
  ".cm-side-kept button:hover": { backgroundColor: "var(--accent-hover)" },
});
