import {
  Check,
  ChevronsDown,
  ChevronsDownUp,
  ChevronsUp,
  type LucideIcon,
  MessageSquarePlus,
  Minus,
  Plus,
  Undo2,
} from "lucide-react";
import { memo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { CombinedHunk } from "@/bindings/CombinedHunk";
import type { CombinedLine } from "@/bindings/CombinedLine";
import type { DiffHunk } from "@/bindings/DiffHunk";
import type { LineEnding } from "@/bindings/LineEnding";
import type { LineKind } from "@/bindings/LineKind";
import type { TextRange } from "@/bindings/TextRange";
import { useSettings } from "@/stores/settings";
import { Button, IconButton } from "../Button";
import { cn } from "../cn";
import { CodeText, EndOfLine } from "./CodeText";
import { type ConflictMarker, type Origin, originOf, REVEAL_STEP, type RevealFrom } from "./model";
import type { Token } from "./segments";
import type { DiffAction, Side } from "./types";

export const actionIcons: Record<DiffAction["kind"], LucideIcon> = {
  stage: Plus,
  unstage: Minus,
  discard: Undo2,
};
export const actionShortcuts: Record<DiffAction["kind"], string> = {
  stage: "enter",
  unstage: "enter",
  discard: "delete",
};

/**
 * Spread rather than written: the linter would ask for a <table>, which cannot hold rows placed one by one,
 * and for cells that take the focus, which the grid keeps for all of them.
 */
export const roles = {
  grid: { role: "grid" },
  rows: { role: "rowgroup" },
  row: { role: "row" },
  cell: { role: "gridcell" },
};

const background: Record<LineKind, string> = {
  context: "",
  added: "bg-added-soft",
  deleted: "bg-removed-soft",
};
const signs: Record<LineKind, ReactNode> = {
  context: null,
  added: <span className="font-semibold text-added">+</span>,
  deleted: <span className="font-semibold text-removed">−</span>,
};
const cellFocus =
  "group-focus-visible/diff:outline-2 group-focus-visible/diff:-outline-offset-2 group-focus-visible/diff:outline-focus";

/** The box that shows whether a line or a block is selected. The gutter around it reacts to the mouse. */
function SelectionBox({ state }: { state: "none" | "some" | "all" }) {
  return (
    <span
      className={cn(
        "flex size-[13px] shrink-0 items-center justify-center rounded-[3px] border compact:size-[11px]",
        state === "none"
          ? "border-line-control opacity-0 group-hover/cell:opacity-100 guided:opacity-60"
          : "border-accent bg-accent text-accent-fg",
      )}
    >
      {state === "all" && <Check className="size-full" strokeWidth={4} />}
      {state === "some" && <Minus className="size-full" strokeWidth={4} />}
    </span>
  );
}

export interface LineCellProps {
  cellId: string;
  /** Position in the difference. Absent for a line that was hidden. */
  lineId?: number;
  kind: LineKind;
  oldLine: number | null;
  newLine: number | null;
  /** Digits of the highest number, for the width of the column. */
  digits: number;
  /** Side by side, the column. Absent when the line stands for both versions. */
  side?: Side | undefined;
  text: string;
  ending: LineEnding;
  showEnding: boolean;
  tokens?: readonly Token[] | undefined;
  changed?: readonly TextRange[];
  showWhitespace: boolean;
  wrap: boolean;
  whole: boolean;
  /** Of <CodeText>. */
  maxIndent: number;
  tabSize: number;
  active: boolean;
  /** Undefined when lines cannot be selected here. */
  selected?: boolean | undefined;
  commentable: boolean;
}

/** One line of one version, or of both when it is unified. Events are handled by the grid. */
export const LineCell = memo(function LineCell(props: LineCellProps) {
  const { cellId, lineId, kind, oldLine, newLine, digits, side, text, ending, tokens, active, selected } =
    props;
  const { t } = useTranslation("diff");
  const changed = kind !== "context";
  const numbers = side === "old" ? [oldLine] : side === "new" ? [newLine] : [oldLine, newLine];
  const number = numbers.findLast((value) => value !== null);
  return (
    <div
      {...roles.cell}
      {...{ "aria-selected": changed ? selected : undefined }}
      id={cellId}
      data-line={lineId}
      data-side={side}
      className={cn(
        "group/cell relative flex min-w-0 flex-1 basis-0",
        background[kind],
        side === "new" && "border-line border-l",
        active && ["z-[1]", cellFocus],
      )}
    >
      <div
        data-gutter={changed && selected !== undefined ? "" : undefined}
        aria-hidden
        className={cn(
          "flex shrink-0 select-none items-start gap-2 self-stretch pl-2 text-subtle text-xs leading-[inherit] compact:gap-1.5 compact:pl-1.5",
          changed && "text-fg",
          selected && "bg-accent-soft shadow-[inset_3px_0_0_var(--accent)]",
          changed && selected !== undefined && "cursor-pointer hover:bg-accent-soft",
        )}
      >
        {selected !== undefined &&
          (changed ? (
            <span className="flex h-[1lh] items-center">
              <SelectionBox state={selected ? "all" : "none"} />
            </span>
          ) : (
            <span className="w-[13px] compact:w-[11px]" />
          ))}
        {numbers.map((value, i) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed pair, old then new
            key={i}
            className="tabular text-right font-mono"
            style={{ width: `${digits}ch` }}
          >
            {value}
          </span>
        ))}
      </div>
      {props.commentable && (
        <span className="relative w-0 shrink-0">
          <button
            type="button"
            tabIndex={-1}
            data-comment
            aria-label={t("comment", { line: number })}
            title={t("comment", { line: number })}
            className={cn(
              "absolute top-0 -left-2 z-[1] flex size-5 items-center justify-center rounded-[5px] bg-accent text-accent-fg opacity-0 group-hover/cell:opacity-100",
              active && "group-focus-visible/diff:opacity-100",
            )}
          >
            <MessageSquarePlus className="size-3.5" aria-hidden />
          </button>
        </span>
      )}
      <span className="w-6 shrink-0 select-none text-center compact:w-4" aria-hidden>
        {signs[kind]}
      </span>
      <span className="sr-only select-none">{t(`line.${kind}`, { line: number })} </span>
      <Code wrap={props.wrap}>
        <CodeText
          text={text}
          tokens={tokens}
          changed={props.changed}
          tone={kind === "context" ? undefined : kind}
          showWhitespace={props.showWhitespace}
          whole={props.whole}
          maxIndent={props.maxIndent}
          tabSize={props.tabSize}
        >
          <EndOfLine ending={ending} show={props.showEnding} />
        </CodeText>
      </Code>
    </div>
  );
});

/** Scrolls sideways through --diff-x, which the grid sets, so that line numbers and buttons stay in place. */
function Code({ wrap, children }: { wrap: boolean; children: ReactNode }) {
  return (
    <span
      dir="ltr"
      data-code
      className="min-w-0 flex-1 select-text overflow-hidden pr-3 [unicode-bidi:isolate]"
    >
      <span
        className={cn(
          "block",
          wrap
            ? "whitespace-pre-wrap [overflow-wrap:anywhere]"
            : "whitespace-pre ml-[calc(var(--diff-x,0px)*-1)]",
        )}
      >
        {children}
      </span>
    </span>
  );
}

export function FillerCell({ side }: { side: Side }) {
  return (
    <div
      {...roles.cell}
      data-side={side}
      className={cn("diff-filler min-w-0 flex-1 basis-0", side === "new" && "border-line border-l")}
    />
  );
}

/* ----------------------------------------------------------------- hunk header */

export interface HunkRowProps {
  cellId: string;
  hunk: DiffHunk;
  hidden: number;
  /** Where hidden lines are being read, or reading them failed. */
  revealing: "busy" | "failed" | undefined;
  onReveal: (from: RevealFrom) => void;
  isFirst: boolean;
  active: boolean;
  /** Undefined when lines cannot be selected here. */
  selection: "none" | "some" | "all" | undefined;
  actions: readonly DiffAction[];
  busy: boolean;
  onAction: (action: DiffAction) => void;
}

export function HunkRow({
  cellId,
  hunk,
  hidden,
  revealing,
  onReveal,
  isFirst,
  active,
  selection,
  actions,
  busy,
  onAction,
}: HunkRowProps) {
  const { t } = useTranslation("diff");
  const mode = useSettings((state) => state.mode);
  const last = Math.max(hunk.newStart, hunk.newStart + hunk.newCount - 1);
  const range = `@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`;
  return (
    <div
      {...roles.cell}
      id={cellId}
      className={cn(
        "group/cell flex min-w-0 flex-1 items-center gap-2 border-line border-y bg-sunken pr-2 font-sans text-muted text-sm compact:gap-1.5",
        active && cellFocus,
      )}
    >
      {selection !== undefined && (
        <span
          data-hunk-gutter
          aria-hidden
          title={t("selectBlock")}
          className="-mr-1 flex cursor-pointer items-center self-stretch pr-1 pl-2 hover:bg-accent-soft compact:pl-1.5"
        >
          <SelectionBox state={selection} />
        </span>
      )}
      {hidden > 0 ? (
        <Reveal hidden={hidden} state={revealing} onReveal={onReveal} isFirst={isFirst} />
      ) : (
        <span className={cn(selection === undefined && "w-1")} />
      )}
      <span className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden text-left" title={range}>
        <span className="tabular max-w-full shrink-0 truncate compact:font-mono compact:text-subtle compact:text-xs">
          {mode === "compact" ? range : t("block", { first: hunk.newStart, last })}
        </span>
        {hunk.heading && (
          <code className="min-w-0 truncate text-subtle" dir="ltr">
            {hunk.heading}
          </code>
        )}
      </span>
      {actions.length > 0 && (
        <span className="flex shrink-0 items-center gap-1">
          {actions.map((action) => (
            <ActionButton
              key={action.kind}
              kind={action.kind}
              label={t(`action.${action.kind}Block`)}
              short={t(`action.${action.kind}`)}
              disabled={busy}
              tabIndex={-1}
              onClick={() => onAction(action)}
            />
          ))}
        </span>
      )}
    </div>
  );
}

/** Guided writes what it does; Visual shortens it; Compact shows an icon with its shortcut as a tooltip. */
export function ActionButton({
  kind,
  label,
  short,
  disabled,
  tabIndex,
  prominent = false,
  onClick,
}: {
  kind: DiffAction["kind"];
  label: string;
  short: string;
  disabled: boolean;
  tabIndex?: number;
  prominent?: boolean;
  onClick: () => void;
}) {
  const mode = useSettings((state) => state.mode);
  const danger = kind === "discard";
  if (mode === "compact" && !prominent) {
    return (
      <IconButton
        icon={actionIcons[kind]}
        label={label}
        shortcut={actionShortcuts[kind]}
        size="sm"
        disabled={disabled}
        tabIndex={tabIndex}
        onClick={onClick}
        className={cn(danger && "hover:text-danger")}
      />
    );
  }
  return (
    <Button
      size="sm"
      variant={danger ? "danger-ghost" : prominent ? "primary" : "secondary"}
      icon={actionIcons[kind]}
      disabled={disabled}
      tabIndex={tabIndex}
      aria-label={label}
      title={mode === "guided" ? undefined : label}
      onClick={onClick}
    >
      {mode === "guided" || prominent ? label : short}
    </Button>
  );
}

function Reveal({
  hidden,
  state,
  onReveal,
  isFirst,
}: {
  hidden: number;
  state: HunkRowProps["revealing"];
  onReveal: (from: RevealFrom) => void;
  isFirst: boolean;
}) {
  const { t } = useTranslation("diff");
  const buttons: { from: RevealFrom; icon: LucideIcon; label: string }[] =
    hidden <= REVEAL_STEP
      ? [{ from: "all", icon: ChevronsDownUp, label: t("reveal.all", { count: hidden }) }]
      : [
          { from: "bottom", icon: ChevronsUp, label: t("reveal.above", { count: REVEAL_STEP }) },
          // Nothing comes before the first block to continue from.
          ...(isFirst
            ? []
            : [
                {
                  from: "top" as const,
                  icon: ChevronsDown,
                  label: t("reveal.below", { count: REVEAL_STEP }),
                },
              ]),
        ];
  return (
    <span className="flex shrink-0 items-center">
      {buttons.map(({ from, icon, label }) => (
        <IconButton
          key={from}
          icon={icon}
          label={label}
          shortcut={from === "top" ? undefined : "e"}
          size="sm"
          tabIndex={-1}
          disabled={state === "busy"}
          onClick={() => onReveal(from)}
        />
      ))}
      {state === "failed" && <span className="ml-1 text-danger text-xs">{t("reveal.failed")}</span>}
    </span>
  );
}

export function EndRow({
  cellId,
  active,
  state,
  onReveal,
}: {
  cellId: string;
  active: boolean;
  state: HunkRowProps["revealing"];
  onReveal: () => void;
}) {
  const { t } = useTranslation("diff");
  return (
    <div
      {...roles.cell}
      id={cellId}
      className={cn(
        "flex flex-1 items-center gap-2 border-line border-t bg-sunken px-2 font-sans",
        active && cellFocus,
      )}
    >
      <Button
        size="sm"
        variant="ghost"
        icon={ChevronsDown}
        tabIndex={-1}
        disabled={state === "busy"}
        onClick={onReveal}
      >
        {t("reveal.more")}
      </Button>
      {state === "failed" && <span className="text-danger text-xs">{t("reveal.failed")}</span>}
    </div>
  );
}

/* ------------------------------------------------------------------ conflicts */

const originClass: Record<Origin, string> = {
  both: "",
  ours: "bg-accent-soft",
  theirs: "bg-renamed-soft",
  neither: "bg-added-soft",
  removed: "bg-removed-soft",
};
export const originSwatches: [Origin | "marker", string][] = [
  ["ours", "bg-accent-soft"],
  ["theirs", "bg-renamed-soft"],
  ["neither", "bg-added-soft"],
  ["removed", "bg-removed-soft"],
  ["marker", "bg-conflict-soft"],
];

export function CombinedHunkRow({
  cellId,
  hunk,
  active,
}: {
  cellId: string;
  hunk: CombinedHunk;
  active: boolean;
}) {
  const { t } = useTranslation("diff");
  const last = Math.max(hunk.newStart, hunk.newStart + hunk.newCount - 1);
  return (
    <div
      {...roles.cell}
      id={cellId}
      className={cn(
        "flex min-w-0 flex-1 items-center gap-2 border-line border-y bg-sunken px-3 font-sans text-muted text-sm",
        active && cellFocus,
      )}
    >
      <span className="tabular shrink-0">{t("block", { first: hunk.newStart, last })}</span>
      <code className="min-w-0 truncate text-subtle" dir="ltr">
        {hunk.heading}
      </code>
    </div>
  );
}

/** A line of a file in conflict: one sign for each side of the merge, as `git diff` prints it. */
export const CombinedCell = memo(function CombinedCell({
  cellId,
  line,
  marker,
  digits,
  showWhitespace,
  wrap,
  whole,
  maxIndent,
  tabSize,
  active,
}: {
  cellId: string;
  line: CombinedLine;
  marker: ConflictMarker | null;
  digits: number;
  showWhitespace: boolean;
  wrap: boolean;
  whole: boolean;
  maxIndent: number;
  tabSize: number;
  active: boolean;
}) {
  const { t } = useTranslation("diff");
  const origin = originOf(line);
  return (
    <div
      {...roles.cell}
      id={cellId}
      className={cn(
        "relative flex min-w-0 flex-1",
        marker ? "bg-conflict-soft font-semibold" : originClass[origin],
        active && ["z-[1]", cellFocus],
      )}
    >
      <span
        aria-hidden
        className={cn(
          "tabular flex shrink-0 select-none items-start justify-end pl-3 text-xs leading-[inherit]",
          origin === "both" ? "text-subtle" : "text-fg",
        )}
        style={{ width: `calc(${digits}ch + 12px)` }}
      >
        {line.newLine}
      </span>
      <span aria-hidden className="flex shrink-0 select-none items-start justify-center px-2 font-semibold">
        {line.sides.map((side, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: ours, theirs, then other parents, in a fixed order
          <span key={i} className="w-[1.2ch]">
            {side === "added" ? "+" : side === "deleted" ? "−" : ""}
          </span>
        ))}
      </span>
      <span className="sr-only select-none">{t(marker ? "origin.marker" : `origin.${origin}`)} </span>
      <Code wrap={wrap}>
        <CodeText
          text={line.text}
          showWhitespace={showWhitespace}
          whole={whole}
          maxIndent={maxIndent}
          tabSize={tabSize}
        >
          <EndOfLine ending={line.ending} show={showWhitespace} />
        </CodeText>
      </Code>
    </div>
  );
});
