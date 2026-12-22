import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronsDown, Copy, ListChecks, MessageSquarePlus, SquareDashedMousePointer } from "lucide-react";
import {
  type ClipboardEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type WheelEvent,
} from "react";
import { useTranslation } from "react-i18next";
import type { DiffHunk } from "@/bindings/DiffHunk";
import type { DiffLine } from "@/bindings/DiffLine";
import type { HunkSelection } from "@/bindings/HunkSelection";
import { type Mode, useSettings } from "@/stores/settings";
import { cn } from "../cn";
import { ContextMenu } from "../Menu";
import type { MenuEntry } from "../types";
import { MAX_LINE_CHARACTERS } from "./CodeText";
import {
  actionIcons,
  CombinedCell,
  CombinedHunkRow,
  EndRow,
  FillerCell,
  HunkRow,
  LineCell,
  roles,
} from "./DiffRows";
import {
  emptyLineSelection,
  endRange,
  extendRange,
  type LineSelection,
  selectAllLines,
  selectedInHunk,
  startRange,
  toggleHunk,
  toHunkSelections,
} from "./lineSelection";
import { columnsOf, type DiffRow, findRow, type Gap, hunkOf, type LineModel, type RevealFrom } from "./model";
import type { DiffPreferences } from "./preferences";
import type { SyntaxHighlighter } from "./syntax";
import type { DiffAction, LineAnchor, LineAnchorKey, Side } from "./types";
import { useCodeMetrics } from "./useCodeMetrics";

/** Pixel heights: a line of code, and the header of a block. */
const heights: Record<Mode, { line: number; header: number }> = {
  guided: { line: 22, header: 40 },
  compact: { line: 18, header: 24 },
  visual: { line: 20, header: 34 },
};

export interface DiffGridProps {
  rows: readonly DiffRow[];
  /** Without lines for a file in conflict, whose rows hold their own. */
  model: LineModel;
  split: boolean;
  /** Names the grid for screen readers. */
  label: string;
  preferences: DiffPreferences;
  syntax: SyntaxHighlighter | null;
  selection: LineSelection;
  /** Absent when lines cannot be selected. */
  onSelectionChange?: ((selection: LineSelection) => void) | undefined;
  /** Those that accept a part of the changes. */
  actions: readonly DiffAction[];
  busy: boolean;
  onAct: (action: DiffAction, hunks: HunkSelection[]) => void;
  onReveal: (gap: Gap, from: RevealFrom) => void;
  revealing: ReadonlyMap<number, "busy" | "failed">;
  /** The lines of a block of revealed context. */
  revealedLines: (block: string) => readonly string[];
  annotations?: ReadonlyMap<LineAnchorKey, ReactNode> | undefined;
  onAddComment?: ((anchor: LineAnchor) => void) | undefined;
}

interface Cursor {
  /** Key of the row that has the keyboard focus. */
  key: string | null;
  /** The column the arrows follow, side by side. */
  side: Side;
}

/**
 * The lines of a difference. Only the visible ones exist in the page. The grid holds the focus, and the
 * buttons inside have a keyboard equivalent:
 *
 *   arrows, Page Up/Down, Home/End   move; with Shift, select
 *   Space                            select the line or the block
 *   Ctrl+A, Escape                   select everything, nothing
 *   Enter, Delete                    stage or unstage, discard: the selection, or else where the cursor is
 *   N, P                             next and previous block
 *   E, C                             show hidden lines, comment
 */
export function DiffGrid(props: DiffGridProps) {
  const { rows, model, split, label, preferences, syntax, selection, onSelectionChange, actions } = props;
  const { t } = useTranslation("diff");
  const mode = useSettings((state) => state.mode);
  const { line: lineHeight, header: headerHeight } = heights[mode];
  const { wrap, showWhitespace, tabSize } = preferences;
  const gridId = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const sideways = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState<Cursor>({ key: null, side: "new" });
  const [whole, setWhole] = useState<ReadonlySet<string>>(new Set());
  const [textSide, setTextSide] = useState<Side>();
  const selectable = onSelectionChange !== undefined;
  const digits = useMemo(() => digitsOf(rows, model), [rows, model]);
  const metrics = useCodeMetrics(scroller, `${mode} ${split} ${digits} ${selectable}`);

  const columns = useMemo(() => {
    const measure = (text = "", key: string) =>
      columnsOf(whole.has(key) ? text : text.slice(0, MAX_LINE_CHARACTERS), tabSize);
    return rows.map((row) => {
      switch (row.type) {
        case "line":
          return measure(model.lines[row.id]?.text, row.key);
        case "pair":
          return Math.max(
            row.old === null ? 0 : measure(model.lines[row.old]?.text, row.key),
            row.new === null || row.new === row.old ? 0 : measure(model.lines[row.new]?.text, row.key),
          );
        case "context":
          return measure(props.revealedLines(row.block)[row.index], row.key);
        case "combined":
          return measure(row.line.text, row.key);
        default:
          return 0;
      }
    });
  }, [rows, model, tabSize, whole, props.revealedLines]);

  /* ------------------------------------------------------------- virtual rows */

  const perLine = Math.max(10, Math.floor(metrics.text / metrics.character));
  const maxIndent = wrap ? Math.floor(perLine / 2) : 0;
  const isHeader = (row: DiffRow | undefined) =>
    row?.type === "hunk" || row?.type === "end" || row?.type === "combinedHunk";
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    getItemKey: useMemo(() => (index: number) => rows[index]?.key ?? index, [rows]),
    estimateSize: (index) => {
      const row = rows[index];
      if (isHeader(row)) return headerHeight;
      if (row?.type === "annotation") return 96;
      return wrap ? Math.max(1, Math.ceil((columns[index] ?? 0) / perLine)) * lineHeight : lineHeight;
    },
    overscan: 10,
    initialRect: { width: 800, height: 600 },
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the virtualizer keeps sizes until told otherwise
  useLayoutEffect(() => virtualizer.measure(), [lineHeight, wrap, perLine, split, tabSize]);

  /** Whether the height depends on how the browser breaks the line. The others are known without measuring. */
  const mustMeasure = (index: number) =>
    rows[index]?.type === "annotation" || (wrap && (columns[index] ?? 0) > perLine * 0.8);

  const widestLine = useMemo(() => columns.reduce((a, b) => Math.max(a, b), 0), [columns]);
  // Some room for what follows the text, such as the mark of a missing line break.
  const overflow = wrap ? 0 : Math.max(0, Math.ceil((widestLine + 4) * metrics.character - metrics.text));
  const scrollSideways = (delta: number) => sideways.current?.scrollBy({ left: delta });
  const onWheel = (event: WheelEvent) => {
    const delta = event.deltaX || (event.shiftKey ? event.deltaY : 0);
    if (delta !== 0) scrollSideways(delta);
  };
  useEffect(() => {
    if (overflow === 0) frame.current?.style.setProperty("--diff-x", "0px");
  }, [overflow]);

  /* ------------------------------------------------------------------- cursor */

  const cursorIndex = useMemo(() => findRow(rows, cursor.key), [rows, cursor.key]);
  // The block that was there is done and none follows: the last one is the nearest that remains.
  const lastBlock = cursor.key !== null && cursorIndex === -1 && rows.findLast((row) => row.type === "hunk");
  if (lastBlock) setCursor({ ...cursor, key: lastBlock.key });
  const sideAt = (row: DiffRow | undefined): Side =>
    row?.type === "pair" && row[cursor.side] === null ? (cursor.side === "old" ? "new" : "old") : cursor.side;
  const lineAt = (row: DiffRow | undefined): number | null =>
    row?.type === "line" ? row.id : row?.type === "pair" ? row[sideAt(row)] : null;
  const cellId = (row: DiffRow, side: Side = sideAt(row)) =>
    `${gridId}-${row.key}${row.type === "pair" || (split && row.type === "context") ? side : ""}`;

  const firstVisible = () =>
    virtualizer.getVirtualItemForOffset(scroller.current?.scrollTop ?? 0)?.index ?? 0;

  const moveTo = (index: number, extend: boolean, step: number) => {
    let target = Math.min(rows.length - 1, Math.max(0, index));
    // Attached comments hold their own focusable content.
    while (rows[target]?.type === "annotation" && rows[target + step]) target += step;
    const row = rows[target];
    if (!row || row.type === "annotation") return;
    setCursor({ ...cursor, key: row.key });
    virtualizer.scrollToIndex(target);
    if (!onSelectionChange) return;
    if (!extend) {
      onSelectionChange(endRange(selection));
      return;
    }
    const from = lineAt(rows[cursorIndex]);
    const started =
      selection.anchor !== null || from === null ? selection : startRange(model, selection, from, true);
    const to = row.type === "hunk" ? lineAt(rows[target + step]) : lineAt(row);
    if (to !== null) onSelectionChange(extendRange(model, started, to, rangeSide(started.anchor ?? to)));
  };

  /** Side by side, a range stays in the column of the line it started from. */
  const rangeSide = (id: number): Side | null => {
    if (!split) return null;
    const kind = model.lines[id]?.kind;
    return kind === "deleted" ? "old" : kind === "added" ? "new" : cursor.side;
  };

  const moveToBlock = (direction: 1 | -1) => {
    const isBlock = (row: DiffRow | undefined) => row?.type === "hunk" || row?.type === "combinedHunk";
    let index = cursorIndex === -1 ? firstVisible() - (direction === 1 ? 1 : 0) : cursorIndex;
    do index += direction;
    while (index >= 0 && index < rows.length && !isBlock(rows[index]));
    const row = rows[index];
    if (!row) return;
    setCursor({ ...cursor, key: row.key });
    onSelectionChange?.(endRange(selection));
    virtualizer.scrollToIndex(index, { align: "start" });
  };

  /* ------------------------------------------------------------------ actions */

  /** What an action applies to: the selection, or else the line or the block at the cursor. */
  const target = (): HunkSelection[] => {
    if (selection.ids.size > 0) return toHunkSelections(model, selection.ids);
    const row = rows[cursorIndex];
    if (row?.type === "hunk") return [{ hunk: row.hunk }];
    const id = lineAt(row);
    return id === null ? [] : toHunkSelections(model, new Set([id]));
  };
  const act = (action: DiffAction | undefined, hunks = target()) => {
    if (action && hunks.length > 0 && !props.busy) props.onAct(action, hunks);
  };
  const primary = actions.find((action) => action.kind !== "discard");
  const discard = actions.find((action) => action.kind === "discard");

  const reveal = (row: DiffRow | undefined) => {
    if (row?.type === "end") props.onReveal(row.gap, "top");
    else if (row?.type === "hunk" && row.hidden > 0) props.onReveal(row.gap, "bottom");
    else if (row) setWhole(new Set([...whole, row.key]));
  };

  const anchorAt = (row: DiffRow | undefined, side: Side): LineAnchor | null => {
    const numbers =
      row?.type === "context"
        ? { old: row.oldLine, new: row.newLine }
        : row?.type === "line"
          ? { old: model.lines[row.id]?.oldLine, new: model.lines[row.id]?.newLine }
          : row?.type === "pair"
            ? {
                old: row.old === null ? null : model.lines[row.old]?.oldLine,
                new: row.new === null ? null : model.lines[row.new]?.newLine,
              }
            : null;
    if (!numbers) return null;
    // Unified: the new version, except for a deleted line.
    const wanted = split ? side : numbers.new ? "new" : "old";
    const line = numbers[wanted];
    return line ? { side: wanted, line } : null;
  };
  const comment = (row: DiffRow | undefined, side: Side) => {
    const anchor = anchorAt(row, side);
    if (anchor) props.onAddComment?.(anchor);
  };

  const selectedText = () =>
    [...selection.ids]
      .sort((a, b) => a - b)
      .map((id) => model.lines[id]?.text)
      .join("\n");
  const textAt = (row: DiffRow | undefined): string | undefined => {
    if (row?.type === "combined") return row.line.text;
    if (row?.type === "context") return props.revealedLines(row.block)[row.index];
    const id = lineAt(row);
    return id === null ? undefined : model.lines[id]?.text;
  };

  /* ----------------------------------------------------------------- keyboard */

  const openMenu = () => {
    const row = rows[cursorIndex];
    const element = (row && document.getElementById(cellId(row))) ?? scroller.current;
    const rect = element?.getBoundingClientRect();
    if (!element || !rect) return;
    element.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + 60,
        clientY: rect.top + Math.min(rect.height, headerHeight),
      }),
    );
  };

  const onKeyDown = (event: KeyboardEvent) => {
    // Attached comments keep their own keys.
    if (event.target !== event.currentTarget) return;
    const { shiftKey } = event;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const row = rows[cursorIndex];
    const page = Math.max(1, Math.floor((scroller.current?.clientHeight ?? 400) / lineHeight) - 2);
    if (mod || event.altKey) {
      if (mod && key === "a" && onSelectionChange) onSelectionChange(selectAllLines(model));
      else if (mod && key === "Home") moveTo(0, shiftKey, 1);
      else if (mod && key === "End") moveTo(rows.length - 1, shiftKey, -1);
      else return;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const start = cursorIndex === -1 ? firstVisible() - 1 : cursorIndex;
    switch (key) {
      case "ArrowDown":
        moveTo(start + 1, shiftKey, 1);
        break;
      case "ArrowUp":
        moveTo(cursorIndex === -1 ? start + 1 : start - 1, shiftKey, -1);
        break;
      case "PageDown":
        moveTo(start + page, shiftKey, 1);
        break;
      case "PageUp":
        moveTo(start - page, shiftKey, -1);
        break;
      case "Home":
        moveTo(0, shiftKey, 1);
        break;
      case "End":
        moveTo(rows.length - 1, shiftKey, -1);
        break;
      case "ArrowLeft":
      case "ArrowRight": {
        const side = key === "ArrowLeft" ? "old" : "new";
        if (split) setCursor({ ...cursor, side });
        else scrollSideways(key === "ArrowLeft" ? -80 : 80);
        break;
      }
      case " ": {
        if (!onSelectionChange) return;
        const id = lineAt(row);
        if (row?.type === "hunk") onSelectionChange(toggleHunk(model, selection, row.hunk));
        else if (id !== null) onSelectionChange(startRange(model, selection, id));
        break;
      }
      case "Enter":
        if (!primary) {
          if (row?.type !== "end" && row?.type !== "hunk") return;
          reveal(row);
        } else if (row?.type === "end") reveal(row);
        else act(primary);
        break;
      case "Delete":
        if (!discard) return;
        act(discard);
        break;
      case "Escape":
        // With nothing selected, Escape closes the panel.
        if (selection.ids.size === 0) return;
        onSelectionChange?.(emptyLineSelection);
        event.nativeEvent.stopPropagation();
        break;
      case "n":
        moveToBlock(1);
        break;
      case "p":
        moveToBlock(-1);
        break;
      case "e":
        reveal(row);
        break;
      case "c":
        if (!props.onAddComment) return;
        comment(row, sideAt(row));
        break;
      case "ContextMenu":
        openMenu();
        break;
      case "F10":
        if (!shiftKey) return;
        openMenu();
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  /* -------------------------------------------------------------------- mouse */

  const rowOf = (element: Element) => {
    const holder = element.closest<HTMLElement>("[data-index]");
    return holder ? rows[Number(holder.dataset.index)] : undefined;
  };
  const sideOf = (element: Element): Side =>
    (element.closest<HTMLElement>("[data-side]")?.dataset.side as Side | undefined) ?? cursor.side;

  const stopDrag = useRef<() => void>(undefined);
  useEffect(() => () => stopDrag.current?.(), []);

  const startDrag = (event: PointerEvent, id: number) => {
    if (!onSelectionChange) return;
    const side = split ? (model.lines[id]?.kind === "deleted" ? "old" : "new") : null;
    let current =
      event.shiftKey && selection.anchor !== null
        ? extendRange(model, selection, id, side)
        : startRange(model, selection, id);
    onSelectionChange(current);
    let y = event.clientY;
    let timer = 0;
    const follow = () => {
      const element = scroller.current;
      if (!element) return;
      const { top } = element.getBoundingClientRect();
      const inside = Math.min(element.clientHeight - 1, Math.max(0, y - top));
      const row = rows[virtualizer.getVirtualItemForOffset(element.scrollTop + inside)?.index ?? -1];
      const under = row?.type === "line" ? row.id : row?.type === "pair" && side ? row[side] : null;
      if (under === null) return;
      const next = extendRange(model, current, under, side);
      if (next.ids.size === current.ids.size) return;
      current = next;
      onSelectionChange(current);
    };
    const onMove = (move: globalThis.PointerEvent) => {
      y = move.clientY;
      follow();
    };
    // Beyond the edges, the grid scrolls: the further the mouse, the faster.
    const scroll = () => {
      const element = scroller.current;
      if (element) {
        const { top } = element.getBoundingClientRect();
        const beyond = Math.min(0, y - top) + Math.max(0, y - top - element.clientHeight);
        if (beyond !== 0) {
          element.scrollTop += beyond / 3;
          follow();
        }
      }
      timer = requestAnimationFrame(scroll);
    };
    const stop = () => {
      cancelAnimationFrame(timer);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
    stopDrag.current = stop;
    timer = requestAnimationFrame(scroll);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };

  const onPointerDown = (event: PointerEvent) => {
    const element = event.target as Element;
    const row = rowOf(element);
    if (!row || row.type === "annotation" || element.closest("button")) return;
    const side = sideOf(element);
    setCursor({ key: row.key, side });
    if (split) setTextSide(side);
    if (event.button !== 0) return;
    const line = element.closest<HTMLElement>("[data-line]")?.dataset.line;
    if (element.closest("[data-gutter]") && line !== undefined) {
      // Keeps the browser from selecting text while the mouse moves.
      event.preventDefault();
      // The outline is for the keyboard.
      scroller.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
      startDrag(event, Number(line));
    } else if (element.closest("[data-hunk-gutter]") && row.type === "hunk") {
      onSelectionChange?.(toggleHunk(model, selection, row.hunk));
    }
  };

  const onClick = (event: React.MouseEvent) => {
    const element = event.target as Element;
    const row = rowOf(element);
    if (!row) return;
    if (element.closest("[data-reveal-line]")) reveal(row);
    else if (element.closest("[data-comment]")) comment(row, sideOf(element));
    else if (event.detail === 0 && element.closest("[data-line]") && !element.closest("button")) {
      // A click made by a screen reader, which has no pointer.
      const id = Number(element.closest<HTMLElement>("[data-line]")?.dataset.line);
      setCursor({ key: row.key, side: sideOf(element) });
      onSelectionChange?.(startRange(model, selection, id));
    }
  };

  const onCopy = (event: ClipboardEvent) => {
    // Text selected with the mouse wins over selected lines.
    if (event.target !== event.currentTarget && !window.getSelection()?.isCollapsed) return;
    if (!window.getSelection()?.isCollapsed) return;
    const text = selection.ids.size > 0 ? selectedText() : textAt(rows[cursorIndex]);
    if (text === undefined) return;
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
  };

  const menuEntries = (): MenuEntry[] => {
    const row = rows[cursorIndex];
    const count = selection.ids.size;
    const id = lineAt(row);
    const line = id === null ? undefined : model.lines[id];
    const block = row?.type === "hunk" ? row.hunk : line ? hunkOf(model, id as number) : null;
    const text = window.getSelection()?.toString() || (count > 0 ? selectedText() : textAt(row));
    const entry = (action: DiffAction, suffix: string, title: string, hunks: HunkSelection[]): MenuEntry => ({
      id: `${action.kind}${suffix}`,
      label: title,
      icon: actionIcons[action.kind],
      danger: action.kind === "discard",
      disabled: props.busy,
      onSelect: () => act(action, hunks),
    });
    const changed = line && line.kind !== "context";
    return [
      ...(count > 0 || changed
        ? actions.map((action) =>
            entry(action, "Lines", t(`action.${action.kind}Lines`, { count: count || 1 }), target()),
          )
        : []),
      ...(block !== null && actions.length > 0
        ? [
            ...actions.map((action) =>
              entry(action, "Block", t(`action.${action.kind}Block`), [{ hunk: block }]),
            ),
            { type: "separator" as const, id: "selection" },
            {
              id: "selectBlock",
              label: t("selectBlock"),
              icon: SquareDashedMousePointer,
              onSelect: () => onSelectionChange?.(toggleHunk(model, selection, block)),
            },
            {
              id: "selectAll",
              label: t("selectAll"),
              icon: ListChecks,
              shortcut: "mod+a",
              onSelect: () => onSelectionChange?.(selectAllLines(model)),
            },
          ]
        : []),
      ...(props.onAddComment && anchorAt(row, sideAt(row))
        ? [
            {
              id: "comment",
              label: t("addComment"),
              icon: MessageSquarePlus,
              shortcut: "c",
              onSelect: () => comment(row, sideAt(row)),
            },
          ]
        : []),
      ...(row?.type === "hunk" && row.hidden > 0
        ? [
            {
              id: "reveal",
              label: t("reveal.menu"),
              icon: ChevronsDown,
              shortcut: "e",
              onSelect: () => reveal(row),
            },
          ]
        : []),
      ...(text
        ? [
            {
              id: "copy",
              label: t("copy"),
              icon: Copy,
              onSelect: () => void navigator.clipboard.writeText(text),
            },
          ]
        : []),
    ];
  };

  /* ---------------------------------------------------------------- rendering */

  const tokensOf = (id: number, side: Side) => {
    const index = hunkOf(model, id);
    const hunk = model.hunks[index];
    if (!syntax || !hunk) return undefined;
    const { texts, places } = sideText(hunk, side);
    return syntax.tokens(`h${index}${side}`, () => texts, places[id - (model.starts[index] ?? 0)] ?? 0);
  };

  const lineCell = (row: DiffRow, id: number, side: Side | undefined, active: boolean) => {
    const line = model.lines[id] as DiffLine;
    const changed = line.kind !== "context";
    return (
      <LineCell
        key={side ?? "both"}
        cellId={cellId(row, side)}
        lineId={id}
        kind={line.kind}
        oldLine={line.oldLine}
        newLine={line.newLine}
        digits={digits}
        side={side}
        text={line.text}
        ending={line.ending}
        showEnding={showWhitespace || (changed && (model.endingChanges[hunkOf(model, id)] ?? false))}
        tokens={tokensOf(id, line.kind === "deleted" ? "old" : "new")}
        changed={line.changed}
        showWhitespace={showWhitespace}
        wrap={wrap}
        whole={whole.has(row.key)}
        maxIndent={maxIndent}
        tabSize={tabSize}
        active={active}
        selected={selectable ? selection.ids.has(id) : undefined}
        commentable={props.onAddComment !== undefined}
      />
    );
  };

  const renderRow = (row: DiffRow, active: boolean): ReactNode => {
    switch (row.type) {
      case "hunk": {
        const count = selectable ? selectedInHunk(model, selection, row.hunk) : 0;
        const all = model.changes[row.hunk] ?? 0;
        return (
          <HunkRow
            cellId={cellId(row)}
            hunk={model.hunks[row.hunk] as LineModel["hunks"][number]}
            hidden={row.hidden}
            revealing={props.revealing.get(row.hunk)}
            onReveal={(from) => props.onReveal(row.gap, from)}
            isFirst={row.hunk === 0}
            active={active}
            selection={selectable ? (count === 0 ? "none" : count < all ? "some" : "all") : undefined}
            actions={actions}
            busy={props.busy}
            onAction={(action) => act(action, [{ hunk: row.hunk }])}
          />
        );
      }
      case "end":
        return (
          <EndRow
            cellId={cellId(row)}
            active={active}
            state={props.revealing.get(row.gap.index)}
            onReveal={() => props.onReveal(row.gap, "top")}
          />
        );
      case "line":
        return lineCell(row, row.id, undefined, active);
      case "pair":
        return (["old", "new"] as const).map((side) => {
          const id = row[side];
          if (id === null) return <FillerCell key={side} side={side} />;
          return lineCell(row, id, side, active && sideAt(row) === side);
        });
      case "context": {
        const text = props.revealedLines(row.block)[row.index] ?? "";
        const tokens = syntax?.tokens(row.block, () => props.revealedLines(row.block), row.index);
        return (split ? (["old", "new"] as const) : [undefined]).map((side) => (
          <LineCell
            key={side ?? "both"}
            cellId={cellId(row, side)}
            kind="context"
            oldLine={row.oldLine}
            newLine={row.newLine}
            digits={digits}
            side={side}
            text={text}
            ending="lf"
            showEnding={false}
            tokens={tokens}
            showWhitespace={showWhitespace}
            wrap={wrap}
            whole={whole.has(row.key)}
            maxIndent={maxIndent}
            tabSize={tabSize}
            active={active && (side === undefined || sideAt(row) === side)}
            selected={selectable ? false : undefined}
            commentable={props.onAddComment !== undefined}
          />
        ));
      }
      case "combinedHunk":
        return <CombinedHunkRow cellId={cellId(row)} hunk={row.hunk} active={active} />;
      case "combined":
        return (
          <CombinedCell
            cellId={cellId(row)}
            line={row.line}
            marker={row.marker}
            digits={digits}
            showWhitespace={showWhitespace}
            wrap={wrap}
            whole={whole.has(row.key)}
            maxIndent={maxIndent}
            tabSize={tabSize}
            active={active}
          />
        );
      case "annotation": {
        const attached = (["old", "new"] as const).map((side) => ({
          side,
          content: row[side] === null ? null : props.annotations?.get(row[side]),
        }));
        return (
          <div {...roles.cell} className="flex min-w-0 flex-1 border-line border-y bg-canvas font-sans">
            {attached
              .filter(({ content }) => split || content)
              .map(({ side, content }) => (
                <div key={side} className="min-w-0 flex-1 select-text">
                  {content}
                </div>
              ))}
          </div>
        );
      }
    }
  };

  const activeRow = rows[cursorIndex];
  const gridAria = {
    ...roles.grid,
    "aria-label": label,
    "aria-rowcount": rows.length,
    "aria-colcount": split ? 2 : 1,
    "aria-readonly": true,
    "aria-multiselectable": selectable || undefined,
    "aria-activedescendant": activeRow && cellId(activeRow),
  };
  const grid = (
    // biome-ignore lint/a11y/noStaticElementInteractions: the role comes from gridAria
    <div
      ref={scroller}
      {...gridAria}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the role comes from gridAria
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onClick={onClick}
      onCopy={onCopy}
      onWheel={onWheel}
      onContextMenu={(event) => {
        const row = rowOf(event.target as Element);
        if (row && row.type !== "annotation")
          setCursor({ key: row.key, side: sideOf(event.target as Element) });
      }}
      className="group/diff relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden font-mono text-sm outline-none [font-variant-ligatures:none] focus-visible:outline-none"
      style={{ lineHeight: `${lineHeight}px`, tabSize }}
    >
      <span data-ruler aria-hidden className="invisible absolute whitespace-pre">
        {"0".repeat(100)}
      </span>
      <div {...roles.rows} className="relative" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map(({ index, key, size, start }) => {
          const row = rows[index];
          if (!row) return null;
          const measured = mustMeasure(index);
          return (
            <div
              key={key}
              {...roles.row}
              {...{ "aria-rowindex": index + 1 }}
              data-index={index}
              ref={measured ? virtualizer.measureElement : undefined}
              // A row of a known height cannot affect the others: the browser need not check.
              className={cn("absolute inset-x-0 top-0 flex", !measured && "contain-strict")}
              style={{ height: measured ? undefined : size, transform: `translateY(${start}px)` }}
            >
              {renderRow(row, index === cursorIndex)}
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <div ref={frame} data-text-side={split ? textSide : undefined} className="flex min-h-0 flex-1 flex-col">
      <ContextMenu entries={menuEntries}>{grid}</ContextMenu>
      {overflow > 0 && (
        <section
          ref={sideways}
          aria-label={t("scrollSideways")}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable from the keyboard
          tabIndex={0}
          onScroll={(event) =>
            frame.current?.style.setProperty("--diff-x", `${event.currentTarget.scrollLeft}px`)
          }
          // A height of its own: some systems draw the scrollbar over the content.
          className="h-3.5 shrink-0 overflow-x-auto overflow-y-hidden border-line border-t bg-surface"
        >
          <div style={{ width: `calc(100% + ${overflow}px)` }} className="h-px" />
        </section>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------- helpers */

/** Digits of the highest line number, and at least two. */
function digitsOf(rows: readonly DiffRow[], model: LineModel): number {
  // Numbers only grow, so the last of each side is the highest.
  const last = { old: 0, new: 0 };
  const see = (oldLine: number | null | undefined, newLine: number | null | undefined) => {
    last.old ||= oldLine ?? 0;
    last.new ||= newLine ?? 0;
  };
  for (let i = rows.length - 1; i >= 0 && !(last.old && last.new); i--) {
    const row = rows[i] as DiffRow;
    if (row.type === "context") see(row.oldLine, row.newLine);
    else if (row.type === "combined") see(row.line.newLine, row.line.newLine);
    else if (row.type === "line") see(model.lines[row.id]?.oldLine, model.lines[row.id]?.newLine);
    else if (row.type === "pair")
      see(model.lines[row.old ?? -1]?.oldLine, model.lines[row.new ?? -1]?.newLine);
  }
  return Math.max(2, String(Math.max(last.old, last.new)).length);
}

interface SideText {
  /** The lines of a hunk as they are on one side. */
  texts: string[];
  /** For each line of the hunk, its place in `texts`. */
  places: Int32Array;
}
const sideTexts = new WeakMap<DiffHunk, Partial<Record<Side, SideText>>>();

function sideText(hunk: DiffHunk, side: Side): SideText {
  const known = sideTexts.get(hunk) ?? {};
  sideTexts.set(hunk, known);
  const existing = known[side];
  if (existing) return existing;
  const texts: string[] = [];
  const places = new Int32Array(hunk.lines.length);
  hunk.lines.forEach((line, i) => {
    places[i] = texts.length;
    if (line.kind !== (side === "old" ? "added" : "deleted")) texts.push(line.text);
  });
  const created = { texts, places };
  known[side] = created;
  return created;
}
