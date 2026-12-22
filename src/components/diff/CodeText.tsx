import { memo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { LineEnding } from "@/bindings/LineEnding";
import type { TextRange } from "@/bindings/TextRange";
import { cn } from "../cn";
import { columnsOf } from "./model";
import { codePoint, type Segment, type Token, toSegments } from "./segments";

/** Longer lines are cut until the user asks for the rest: a minified file can hold megabytes in one line. */
export const MAX_LINE_CHARACTERS = 2_000;

export interface CodeTextProps {
  text: string;
  tokens?: readonly Token[] | undefined;
  changed?: readonly TextRange[] | undefined;
  /** Colour of the words that changed. */
  tone?: "added" | "deleted" | undefined;
  showWhitespace: boolean;
  /** Shows the line in full however long it is. */
  whole: boolean;
  /** Columns up to which the indentation is kept on the lines that wrap. 0 when they do not wrap. */
  maxIndent: number;
  tabSize: number;
  /** What follows the text on its last line. */
  children?: ReactNode;
}

/** The text of one line. Repository content is only ever inserted as text. */
export const CodeText = memo(function CodeText({
  text,
  tokens,
  changed,
  tone,
  showWhitespace,
  whole,
  maxIndent,
  tabSize,
  children,
}: CodeTextProps) {
  const { t } = useTranslation("diff");
  const cut = !whole && text.length > MAX_LINE_CHARACTERS;
  const shown = cut ? text.slice(0, MAX_LINE_CHARACTERS) : text;
  const indentation = maxIndent > 0 ? (/^[ \t]+(?=\S)/.exec(shown)?.[0] ?? "") : "";
  const indent = columnsOf(indentation, tabSize);
  const splitAt = indent <= maxIndent ? indentation.length : 0;
  const pieces = toSegments(shown, { tokens, changed: changed ?? [], showWhitespace, splitAt }).map(
    (segment) => ({
      start: segment.start,
      element: <Piece key={segment.start} segment={segment} tone={tone} />,
    }),
  );
  return (
    <span className="block" style={splitAt > 0 ? { paddingLeft: `${indent}ch` } : undefined}>
      {splitAt > 0 && (
        // Floated into the padding: the indentation applies to the whole line, and the browser cannot break
        // right after it, which would leave an empty row. It is still copied with the text.
        <span className="float-left" style={{ marginLeft: `-${indent}ch` }}>
          {pieces.filter(({ start }) => start < splitAt).map(({ element }) => element)}
        </span>
      )}
      {pieces.filter(({ start }) => start >= splitAt).map(({ element }) => element)}
      {cut && (
        <button
          type="button"
          tabIndex={-1}
          data-reveal-line
          className="mx-1.5 select-none whitespace-nowrap rounded-[4px] bg-accent-soft px-1.5 font-sans text-accent-text text-xs"
        >
          {t("restOfLine", { count: text.length - MAX_LINE_CHARACTERS })}
        </button>
      )}
      {children}
    </span>
  );
});

function Piece({ segment, tone }: { segment: Segment; tone: CodeTextProps["tone"] }) {
  const { text, className, changed, kind } = segment;
  const emphasis =
    changed && (tone === "added" ? "bg-added-strong" : tone === "deleted" ? "bg-removed-strong" : undefined);
  if (kind === "invisible") {
    return (
      <span className="mx-px rounded-[3px] bg-conflict-soft px-0.5 font-sans text-conflict text-xs">
        {codePoint(text)}
      </span>
    );
  }
  if (kind !== "text") {
    return (
      <span
        className={cn(kind === "tab" ? "ws-tab" : "ws-space", emphasis)}
        data-marks={kind === "space" ? "·".repeat(text.length) : undefined}
      >
        {text}
      </span>
    );
  }
  if (!className && !emphasis) return text;
  return <span className={cn(className, emphasis)}>{text}</span>;
}

/** What ends a line: always shown when it is missing, and on request or when it changed otherwise. */
export function EndOfLine({ ending, show }: { ending: LineEnding; show: boolean }) {
  const { t } = useTranslation("diff");
  if (ending !== "none" && !show) return null;
  return (
    <span className="ml-1.5 inline-block select-none whitespace-nowrap align-baseline font-sans text-subtle text-xs">
      {ending === "none" ? (
        <span className="rounded-[4px] border border-current/40 px-1">{t("noNewline")}</span>
      ) : (
        <abbr
          title={t(ending === "crLf" ? "ending.crLf" : "ending.lf")}
          className={cn("no-underline", ending === "crLf" && "rounded-[4px] border border-current/40 px-1")}
        >
          {ending === "crLf" ? "CRLF" : "LF"}
        </abbr>
      )}
    </span>
  );
}
