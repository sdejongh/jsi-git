import { useVirtualizer } from "@tanstack/react-virtual";
import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { useDensity } from "@/stores/settings";
import { cn } from "./cn";
import { ContextMenu } from "./Menu";
import { emptySelection, moveActive, retain, type SelectionState, select, selectAll } from "./selection";
import type { MenuEntry } from "./types";

export interface RowState {
  index: number;
  selected: boolean;
  /** Has the keyboard focus. */
  active: boolean;
}

export interface VirtualListProps<T> {
  items: readonly T[];
  getKey: (item: T) => string;
  renderRow: (item: T, state: RowState) => ReactNode;
  /** Names the list for screen readers. */
  label: string;
  /** Text matched when typing letters to jump to a row. */
  getText?: (item: T) => string;
  selectionMode?: "single" | "multiple";
  /** Selected keys, when the caller owns the selection. */
  selectedKeys?: readonly string[];
  onSelectionChange?: (keys: string[], activeKey: string | null) => void;
  /** Enter or double click. */
  onActivate?: (item: T) => void;
  /** Space, for example to stage a file. Without it, Space toggles the selection. */
  onSpace?: (items: T[]) => void;
  /** Delete key. */
  onDelete?: (items: T[]) => void;
  /** Menu for the selected rows. A right click on an unselected row selects it first. */
  contextMenu?: (items: T[]) => readonly MenuEntry[];
  /** Pixels. Defaults to the row height of the current mode. */
  rowHeight?: number;
  /** Called when the end is near, to load the next page. */
  onEndReached?: () => void;
  /** Shown when there are no items. */
  empty?: ReactNode;
  className?: string;
  rowClassName?: string;
  /** Names a row for screen readers, when what it draws does not say it. */
  getLabel?: (item: T) => string;
  /**
   * Shortcuts of the caller, such as "go to the parent". Return the key of the row to move to, or null to
   * swallow the event; undefined leaves it to the list.
   */
  keyTarget?: (event: KeyboardEvent, active: T) => string | null | undefined;
  handle?: Ref<ListHandle>;
}

export interface ListHandle {
  /** Selects a row, scrolls to it and takes the focus. False when the key is not in the list. */
  reveal: (key: string) => boolean;
}

/** Set by <VirtualTree>. */
export interface TreeAdapter<T> {
  level: (item: T) => number;
  expanded: (item: T) => boolean | undefined;
  toggle: (item: T, open: boolean) => void;
  parentKey: (item: T) => string | null;
}

/**
 * A list that renders only visible rows and follows the listbox keyboard pattern: arrows, Page Up/Down,
 * Home/End, Shift and Ctrl for multiple selection, Ctrl+A, type to jump, Shift+F10 for the menu.
 * The list holds the focus, so controls inside rows need `tabIndex={-1}` and a keyboard equivalent.
 */
export function VirtualList<T>(props: VirtualListProps<T>) {
  return <ListCore {...props} />;
}

export function ListCore<T>({
  items,
  getKey,
  renderRow,
  label,
  getText,
  selectionMode = "single",
  selectedKeys,
  onSelectionChange,
  onActivate,
  onSpace,
  onDelete,
  contextMenu,
  rowHeight,
  onEndReached,
  empty,
  className,
  rowClassName,
  getLabel,
  keyTarget,
  handle,
  tree,
}: VirtualListProps<T> & { tree?: TreeAdapter<T> }) {
  const density = useDensity();
  const height = rowHeight ?? density.row;
  const listId = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const multiple = selectionMode === "multiple";
  const [own, setOwn] = useState<SelectionState>(emptySelection);
  const keys = useMemo(() => items.map(getKey), [items, getKey]);
  const positions = useMemo(() => new Map(keys.map((key, index) => [key, index])), [keys]);
  const indexOf = (key: string | null) => (key === null ? -1 : (positions.get(key) ?? -1));

  const state = useMemo<SelectionState>(() => {
    const current = retain(own, positions);
    if (!selectedKeys) return current;
    const active = current.active ?? selectedKeys.find((key) => positions.has(key)) ?? null;
    return { selected: new Set(selectedKeys), active, anchor: current.anchor ?? active };
  }, [own, positions, selectedKeys]);

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => height,
    overscan: 12,
    initialRect: { width: 400, height: 600 },
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: the virtualizer caches sizes until told otherwise
  useEffect(() => virtualizer.measure(), [height]);

  const rows = virtualizer.getVirtualItems();
  const lastIndex = rows.at(-1)?.index ?? -1;
  useEffect(() => {
    if (onEndReached && items.length > 0 && lastIndex >= items.length - 20) onEndReached();
  }, [lastIndex, items.length, onEndReached]);

  const commit = (next: SelectionState) => {
    setOwn(next);
    const changed =
      next.active !== state.active ||
      next.selected.size !== state.selected.size ||
      [...next.selected].some((key) => !state.selected.has(key));
    if (changed) onSelectionChange?.([...next.selected], next.active);
  };

  const itemsOf = (selection: SelectionState) =>
    items.filter((_, i) => selection.selected.has(keys[i] as string));

  const goTo = (index: number, event: KeyboardEvent) => {
    const clamped = Math.min(items.length - 1, Math.max(0, index));
    const key = keys[clamped];
    if (key === undefined) return;
    const toggle = event.ctrlKey || event.metaKey;
    commit(
      toggle && !event.shiftKey && multiple
        ? moveActive(state, key)
        : select(state, keys, key, { extend: event.shiftKey, toggle: toggle && event.shiftKey }, multiple),
    );
    virtualizer.scrollToIndex(clamped);
  };

  useImperativeHandle(handle, () => ({
    reveal: (key) => {
      const index = indexOf(key);
      if (index === -1) return false;
      commit(select(state, keys, key, {}, multiple));
      virtualizer.scrollToIndex(index, { align: "center" });
      scroller.current?.focus({ preventScroll: true });
      return true;
    },
  }));

  const openMenuFromKeyboard = () => {
    const row = state.active === null ? null : document.getElementById(rowId(state.active));
    const rect = (row ?? scroller.current)?.getBoundingClientRect();
    if (!rect) return;
    (row ?? scroller.current)?.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + 32,
        clientY: rect.top + Math.min(rect.height, height),
      }),
    );
  };

  const rowId = (key: string) => `${listId}-${key}`;

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget) return;
    const index = indexOf(state.active);
    const current = items[index];
    const target = current === undefined ? undefined : keyTarget?.(event, current);
    if (target !== undefined) {
      if (target !== null && positions.has(target)) {
        commit(select(state, keys, target, {}, multiple));
        virtualizer.scrollToIndex(indexOf(target));
      }
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    // Alt with an arrow is a shortcut of the view, such as "next conflict".
    if (event.altKey) return;
    const page = Math.max(1, Math.floor((scroller.current?.clientHeight ?? 400) / height) - 1);
    const mod = event.ctrlKey || event.metaKey;
    switch (event.key) {
      case "ArrowDown":
        goTo(index + 1, event);
        break;
      case "ArrowUp":
        goTo(index === -1 ? items.length - 1 : index - 1, event);
        break;
      case "PageDown":
        goTo(index + page, event);
        break;
      case "PageUp":
        goTo(index - page, event);
        break;
      case "Home":
        goTo(0, event);
        break;
      case "End":
        goTo(items.length - 1, event);
        break;
      case "ArrowRight":
        if (!tree || !current) return;
        if (tree.expanded(current) === false) tree.toggle(current, true);
        else if (tree.expanded(current)) goTo(index + 1, event);
        break;
      case "ArrowLeft": {
        if (!tree || !current) return;
        if (tree.expanded(current)) {
          tree.toggle(current, false);
          break;
        }
        const parent = tree.parentKey(current);
        if (parent !== null) goTo(indexOf(parent), event);
        break;
      }
      case "Enter":
        if (!current) return;
        if (onActivate) onActivate(current);
        else if (tree && tree.expanded(current) !== undefined) tree.toggle(current, !tree.expanded(current));
        else return;
        break;
      case " ":
        if (state.active === null) return;
        if (onSpace && !mod) onSpace(itemsOf(state));
        else commit(select(state, keys, state.active, { toggle: true }, multiple));
        break;
      case "Delete":
        if (!onDelete || state.selected.size === 0) return;
        onDelete(itemsOf(state));
        break;
      case "ContextMenu":
        openMenuFromKeyboard();
        break;
      case "F10":
        if (!event.shiftKey) return;
        openMenuFromKeyboard();
        break;
      default: {
        if (mod && event.key.toLowerCase() === "a" && multiple) {
          commit(selectAll(state, keys));
          break;
        }
        if (!getText || mod || event.altKey || event.key.length !== 1) return;
        const now = Date.now();
        typed.current = {
          text: (now - typed.current.at < 700 ? typed.current.text : "") + event.key.toLocaleLowerCase(),
          at: now,
        };
        const { text } = typed.current;
        const start = text.length > 1 ? index : index + 1;
        const order = items.map((_, i) => (Math.max(0, start) + i) % items.length);
        const found = order.find((i) =>
          getText(items[i] as T)
            .toLocaleLowerCase()
            .startsWith(text),
        );
        if (found !== undefined) goTo(found, event);
      }
    }
    event.preventDefault();
    event.stopPropagation();
  };

  if (items.length === 0 && empty) return <div className={cn("min-h-0 flex-1", className)}>{empty}</div>;

  // Spread because the role depends on the kind of list, which the linter cannot follow.
  const listAria = {
    role: tree ? "tree" : "listbox",
    "aria-label": label,
    "aria-multiselectable": multiple || undefined,
    "aria-activedescendant": state.active === null ? undefined : rowId(state.active),
  };
  const rowAria = (item: T, index: number, selected: boolean) => ({
    role: tree ? "treeitem" : "option",
    "aria-selected": selected,
    ...(tree
      ? { "aria-level": tree.level(item), "aria-expanded": tree.expanded(item) }
      : { "aria-setsize": items.length, "aria-posinset": index + 1 }),
  });

  const list = (
    // biome-ignore lint/a11y/noStaticElementInteractions: the role comes from listAria
    <div
      ref={scroller}
      {...listAria}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the role comes from listAria
      tabIndex={0}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => {
        const row = (event.target as HTMLElement).closest<HTMLElement>("[data-row]");
        const key = row ? keys[Number(row.dataset.row)] : undefined;
        if (key !== undefined && !state.selected.has(key)) commit(select(state, keys, key, {}, multiple));
      }}
      className={cn(
        "group/list relative min-h-0 flex-1 overflow-auto p-1.5 outline-none focus-visible:outline-none compact:p-0.5",
        className,
      )}
    >
      <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {rows.map((row) => {
          const item = items[row.index];
          const key = keys[row.index];
          if (item === undefined || key === undefined) return null;
          const selected = state.selected.has(key);
          const active = state.active === key;
          return (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the list handles the keyboard
            // biome-ignore lint/a11y/noStaticElementInteractions: the role comes from rowAria
            // biome-ignore lint/a11y/useAriaPropsSupportedByRole: the role (option or treeitem) comes from rowAria
            <div
              key={key}
              id={rowId(key)}
              data-row={row.index}
              {...rowAria(item, row.index, selected)}
              aria-label={getLabel?.(item)}
              onClick={(event) => {
                commit(
                  select(
                    state,
                    keys,
                    key,
                    { toggle: event.ctrlKey || event.metaKey, extend: event.shiftKey },
                    multiple,
                  ),
                );
              }}
              onDoubleClick={() => onActivate?.(item)}
              style={{ height: row.size, transform: `translateY(${row.start}px)` }}
              className={cn(
                "absolute inset-x-0 top-0 flex items-center rounded-row px-2.5 compact:px-2",
                selected ? "bg-selected" : "hover:bg-hover",
                active &&
                  "group-focus-visible/list:outline-2 group-focus-visible/list:-outline-offset-2 group-focus-visible/list:outline-focus",
                rowClassName,
              )}
            >
              {renderRow(item, { index: row.index, selected, active })}
            </div>
          );
        })}
      </div>
    </div>
  );

  if (!contextMenu) return list;
  return <ContextMenu entries={() => contextMenu(itemsOf(state))}>{list}</ContextMenu>;
}
