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
import { type Mode, useSettings } from "@/stores/settings";
import { cn } from "../cn";
import { CodeText, MAX_LINE_CHARACTERS } from "../diff/CodeText";
import { MAX_SYNTAX_LENGTH, useSyntax } from "../diff/syntax";

export const codeLineHeight: Record<Mode, number> = { guided: 22, compact: 18, visual: 20 };
/** Above the size that can be coloured at once, each block of lines is parsed on its own. */
const BLOCK = 400;
const TAB_SIZE = 4;

export interface CodeLinesHandle {
  /** Moves the cursor to a line (from 0), shows it and takes the focus. */
  reveal: (index: number) => void;
}

export interface CodeLinesProps {
  lines: readonly string[];
  /** Chooses the syntax colours. */
  path: string;
  label: string;
  /** The line with the cursor, from 0. */
  active: number;
  onActiveChange: (index: number) => void;
  /** Enter or double click. */
  onActivate?: (index: number) => void;
  /** Before the line numbers, fixed when scrolling sideways. */
  renderGutter?: (index: number) => ReactNode;
  /** Pixels. */
  gutterWidth?: number;
  rowClassName?: (index: number) => string | undefined;
  /** Says what the gutter shows for the line, to screen readers. */
  describe?: (index: number) => string;
  /** Keys of the caller, tried first. Return true when handled. */
  onKey?: (event: KeyboardEvent, active: number) => boolean;
  handle?: Ref<CodeLinesHandle>;
  className?: string;
}

/**
 * Read-only lines of code with their numbers. Only the visible ones exist in the page, so that very long
 * files stay smooth. The arrows, Page Up/Down, Home and End move a cursor; Ctrl+C copies its line.
 */
export function CodeLines({
  lines,
  path,
  label,
  active,
  onActiveChange,
  onActivate,
  renderGutter,
  gutterWidth = 0,
  rowClassName,
  describe,
  onKey,
  handle,
  className,
}: CodeLinesProps) {
  const mode = useSettings((state) => state.mode);
  const height = codeLineHeight[mode];
  const id = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const [whole, setWhole] = useState<ReadonlySet<number>>(new Set());
  const { columns, isHuge } = useMemo(() => {
    let longest = 0;
    let total = 0;
    for (const line of lines) {
      total += line.length + 1;
      let length = line.length;
      for (let at = line.indexOf("\t"); at !== -1; at = line.indexOf("\t", at + 1)) length += TAB_SIZE - 1;
      longest = Math.max(longest, Math.min(length, MAX_LINE_CHARACTERS + 40));
    }
    return { columns: longest, isHuge: total > MAX_SYNTAX_LENGTH };
  }, [lines]);
  const syntax = useSyntax(path, lines);
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => height,
    overscan: 20,
    initialRect: { width: 600, height: 600 },
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the virtualizer caches sizes until told otherwise
  useEffect(() => virtualizer.measure(), [height]);

  useImperativeHandle(handle, () => ({
    reveal: (index) => {
      const target = Math.min(lines.length - 1, Math.max(0, index));
      onActiveChange(target);
      virtualizer.scrollToIndex(target, { align: "center" });
      scroller.current?.focus({ preventScroll: true });
    },
  }));

  const move = (index: number) => {
    const target = Math.min(lines.length - 1, Math.max(0, index));
    onActiveChange(target);
    virtualizer.scrollToIndex(target);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget) return;
    if (onKey?.(event, active)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.altKey) return;
    const page = Math.max(1, Math.floor((scroller.current?.clientHeight ?? 400) / height) - 1);
    const mod = event.ctrlKey || event.metaKey;
    if (event.key === "ArrowDown") move(active + 1);
    else if (event.key === "ArrowUp") move(active - 1);
    else if (event.key === "PageDown") move(active + page);
    else if (event.key === "PageUp") move(active - page);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(lines.length - 1);
    else if (event.key === "Enter" && onActivate) onActivate(active);
    else if (mod && event.key.toLowerCase() === "c" && !window.getSelection()?.toString()) {
      void navigator.clipboard.writeText(lines[active] ?? "");
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const digits = String(lines.length).length;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a virtualised grid cannot be a table
    <div
      ref={scroller}
      role="grid"
      aria-label={label}
      aria-rowcount={lines.length}
      aria-activedescendant={`${id}-${active}`}
      tabIndex={0}
      onKeyDown={onKeyDown}
      className={cn(
        "group/code relative min-h-0 flex-1 overflow-auto bg-surface font-mono text-sm leading-none outline-none",
        className,
      )}
    >
      <div
        className="relative"
        style={{
          height: virtualizer.getTotalSize(),
          width: `calc(${gutterWidth}px + ${digits + columns + 6}ch)`,
          minWidth: "100%",
          tabSize: TAB_SIZE,
        }}
      >
        {virtualizer.getVirtualItems().map((row) => {
          const index = row.index;
          const text = lines[index] ?? "";
          const block = isHuge ? Math.floor(index / BLOCK) : 0;
          const tokens = syntax?.tokens(
            String(block),
            () => (isHuge ? lines.slice(block * BLOCK, (block + 1) * BLOCK) : lines),
            isHuge ? index - block * BLOCK : index,
          );
          const isActive = index === active;
          return (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the grid handles the keyboard
            // biome-ignore lint/a11y/useSemanticElements: a virtualised grid cannot be a table
            // biome-ignore lint/a11y/useFocusableInteractive: the grid holds the focus
            <div
              key={row.key}
              id={`${id}-${index}`}
              role="row"
              aria-rowindex={index + 1}
              aria-selected={isActive}
              data-line={index + 1}
              onClick={(event) => {
                if ((event.target as HTMLElement).closest("[data-reveal-line]")) {
                  setWhole(new Set([...whole, index]));
                }
                onActiveChange(index);
              }}
              onDoubleClick={() => onActivate?.(index)}
              style={{ height: row.size, transform: `translateY(${row.start}px)` }}
              className={cn(
                "absolute inset-x-0 top-0 flex items-stretch",
                rowClassName?.(index),
                isActive &&
                  "bg-selected group-focus-visible/code:outline-2 group-focus-visible/code:-outline-offset-2 group-focus-visible/code:outline-focus",
              )}
            >
              {renderGutter && (
                // biome-ignore lint/a11y/useSemanticElements: part of the grid
                // biome-ignore lint/a11y/useFocusableInteractive: the grid holds the focus
                <div
                  role="gridcell"
                  className="sticky left-0 z-[1] shrink-0 bg-surface"
                  style={{ width: gutterWidth }}
                >
                  {renderGutter(index)}
                </div>
              )}
              {/* biome-ignore lint/a11y/useSemanticElements: part of the grid */}
              {/* biome-ignore lint/a11y/useFocusableInteractive: the grid holds the focus */}
              <span
                role="rowheader"
                className="flex shrink-0 select-none items-center justify-end pr-3 pl-2 text-subtle"
                style={{ width: `calc(${digits}ch + 20px)` }}
              >
                {index + 1}
              </span>
              {/* biome-ignore lint/a11y/useSemanticElements: part of the grid */}
              {/* biome-ignore lint/a11y/useFocusableInteractive: the grid holds the focus */}
              <span role="gridcell" className="flex min-w-0 select-text items-center whitespace-pre pr-6">
                <CodeText
                  text={text}
                  tokens={tokens}
                  showWhitespace={false}
                  whole={whole.has(index)}
                  maxIndent={0}
                  tabSize={TAB_SIZE}
                />
                {describe && <span className="sr-only">{describe(index)}</span>}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The lines of a text, without their endings. A final line break does not make an empty line. */
export function splitLines(text: string): string[] {
  const lines = text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return lines;
}
