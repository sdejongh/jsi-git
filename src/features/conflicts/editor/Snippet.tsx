import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/components";
import { sideClass } from "../colors";
import type { Conflict } from "../model/regions";
import type { Side } from "../model/sides";
import { sideChanges, type TextRange } from "./words";

const contextLines = 2;

/** The last lines of a text, or the first ones, to show where a conflict is. */
export function nearLines(text: string, where: "before" | "after"): string {
  const lines = text.split("\n");
  if (text.endsWith("\n")) lines.pop();
  if (text === "") return "";
  return (where === "before" ? lines.slice(-contextLines) : lines.slice(0, contextLines)).join("\n");
}

function withMarks(text: string, ranges: readonly TextRange[], className: string) {
  const parts: React.ReactNode[] = [];
  let at = 0;
  for (const { from, to } of ranges) {
    parts.push(
      text.slice(at, from),
      <mark key={from} className={cn("rounded-[2px] text-inherit", className)}>
        {text.slice(from, to)}
      </mark>,
    );
    at = to;
  }
  return [...parts, text.slice(at)];
}

/** The lines of one side for one conflict, with a little of what surrounds them. */
export function Snippet({
  conflict,
  side,
  before,
  after,
  label,
}: {
  conflict: Conflict;
  side: Side;
  before: string;
  after: string;
  label: string;
}) {
  const { t } = useTranslation("conflicts");
  const text = conflict[side].replace(/\n$/, "");
  const ranges = useMemo(
    () => sideChanges(conflict, side).filter((range) => range.to <= text.length),
    [conflict, side, text],
  );
  const around = "block whitespace-pre px-3.5 text-subtle";
  return (
    <section
      aria-label={label}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable from the keyboard
      tabIndex={0}
      className="@max-[559px]:col-span-2 max-h-56 min-h-0 select-text @min-[560px]:max-h-none overflow-auto py-2 font-mono text-sm leading-[1.55] [font-variant-ligatures:none] focus-visible:-outline-offset-2"
    >
      <div className="w-max min-w-full">
        {before && <span className={around}>{before}</span>}
        {conflict[side] === "" ? (
          <span className={cn("block px-3.5 font-sans text-muted italic", sideClass[side].soft)}>
            {t("side.empty")}
          </span>
        ) : (
          <span
            className={cn(
              "block whitespace-pre border-l-3 pr-3.5 pl-[11px]",
              sideClass[side].soft,
              sideClass[side].border,
            )}
          >
            {withMarks(text, ranges, sideClass[side].word)}
          </span>
        )}
        {after && <span className={around}>{after}</span>}
      </div>
    </section>
  );
}
