import { Info } from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import type { DiffOptions } from "@/bindings/DiffOptions";
import type { DiffSides } from "@/bindings/DiffSides";
import type { FileDiff } from "@/bindings/FileDiff";
import type { HunkSelection } from "@/bindings/HunkSelection";
import { useSettings } from "@/stores/settings";
import { Button } from "../Button";
import { Explain } from "../Explain";
import { SkeletonRows } from "../Feedback";
import { PanelHeader } from "../PanelHeader";
import { displayPath } from "../path";
import { FilePath } from "../Text";
import { DiffGrid } from "./DiffGrid";
import { actionIcons, originSwatches } from "./DiffRows";
import { DiffFacts, DiffState, describeFacts } from "./DiffState";
import { DiffToolbar } from "./DiffToolbar";
import { ImageDiff } from "./ImageDiff";
import { canCompareImages } from "./images";
import { emptyLineSelection, toHunkSelections } from "./lineSelection";
import { buildCombinedRows, buildRows, contextBlock } from "./model";
import { useDiffPreferences } from "./preferences";
import { SelectionBar } from "./SelectionBar";
import { MAX_SYNTAX_LENGTH, useSyntax } from "./syntax";
import {
  type Blocker,
  type ContextRange,
  type DiffAction,
  type LineAnchor,
  type LineAnchorKey,
  partialBlocker,
} from "./types";
import { useDiffState } from "./useDiffState";

/** Below this width, in pixels, two columns of code are too narrow to read. */
const MIN_SPLIT_WIDTH = 680;

export interface FileDiffViewProps {
  diff: FileDiff;
  /** The options `diff` was read with. Actions send them back, because git reads it again to check it. */
  options?: DiffOptions;
  /** What can be done with a part of the changes. Omit it to only read. */
  actions?: readonly DiffAction[];
  /**
   * Reads unchanged lines of the file, without their line ending. Fewer than asked for means the end of the
   * file. Without it, hidden lines cannot be shown.
   */
  onReadContext?: (range: ContextRange) => Promise<readonly string[]>;
  /** Reads the difference again without a limit of size. */
  onLoadLarge?: () => void;
  /** Both versions of an image. Read them when `canCompareImages(diff)`. */
  sides?: DiffSides | "loading" | undefined;
  /** Content shown under some lines, such as comments. The keys come from `lineAnchorKey()`. */
  annotations?: ReadonlyMap<LineAnchorKey, ReactNode>;
  /** Offers a button on each line. */
  onAddComment?: (anchor: LineAnchor) => void;
  /** Next to the file name, such as a badge. */
  meta?: ReactNode;
  /** Before the view options. */
  headerActions?: ReactNode;
}

/**
 * The changes of one file, whatever they are. It fills its parent, which is a flex column. Give it a `key`
 * made of the path and of what is compared, so that each file starts at the top.
 */
export function FileDiffView({
  diff,
  options,
  actions = [],
  onReadContext,
  onLoadLarge,
  sides,
  annotations,
  onAddComment,
  meta,
  headerActions,
}: FileDiffViewProps) {
  const { t } = useTranslation("diff");
  const { content } = diff;
  const [preferences] = useDiffPreferences();
  const [display, setDisplay] = useState<"code" | "image">("code");
  const [busy, setBusy] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const width = useWidth(container);
  const state = useDiffState(diff, onReadContext);
  const { model, selection, revealed } = state;

  const hasRoom = width >= MIN_SPLIT_WIDTH;
  const hasCode = content.type === "text" || content.type === "combined";
  const hasImage = sides !== undefined && canCompareImages(diff);
  const showsImage = hasImage && (!hasCode || display === "image");
  const split = content.type === "text" && hasRoom && preferences.view === "split";
  const isTooLong = model.length > MAX_SYNTAX_LENGTH;
  const syntax = useSyntax(
    // Conflict markers are not code, and would throw off the colours of what follows.
    content.type === "text" && preferences.syntaxColours && !isTooLong ? diff.path : null,
    model,
  );

  const contextLines = options?.contextLines ?? 3;
  // Nothing is hidden in a file that has only one version.
  const expandable = onReadContext !== undefined && diff.change !== "added" && diff.change !== "deleted";
  const rows = useMemo(
    () =>
      content.type === "combined"
        ? buildCombinedRows(content.hunks)
        : buildRows(model, {
            split,
            expandable,
            contextLines,
            revealed,
            annotated: new Set(annotations?.keys()),
          }),
    [content, model, split, expandable, contextLines, revealed, annotations],
  );
  const revealedLines = useCallback(
    (block: string) => {
      for (const [gap, { top, bottom }] of revealed) {
        if (block === contextBlock(gap, "top")) return top;
        if (block === contextBlock(gap, "bottom")) return bottom;
      }
      return [];
    },
    [revealed],
  );

  const blockers = actions.map((action) => partialBlocker(diff, options, action.kind));
  const lineActions = actions.filter((_, i) => blockers[i] === null);
  const fileActions = actions.filter((_, i) => blockers[i] !== null);
  const blocker = blockers.find((reason) => reason !== null);

  const wait = async (run: () => unknown) => {
    setBusy(true);
    try {
      await run();
    } catch {
      // The caller reports its errors. The selection stays, to try again.
    } finally {
      setBusy(false);
    }
  };
  const act = (action: DiffAction, hunks: HunkSelection[]) =>
    void wait(() =>
      action.onLines({
        path: diff.path,
        ...(diff.originalPath === null ? {} : { originalPath: diff.originalPath }),
        ...(options ? { options } : {}),
        fingerprint: diff.fingerprint,
        hunks,
      }),
    );
  const fileButtons = fileActions.map((action) => (
    <Button
      key={action.kind}
      size="sm"
      variant={action.kind === "discard" ? "danger-ghost" : "secondary"}
      icon={actionIcons[action.kind]}
      disabled={busy}
      onClick={() => void wait(action.onFile)}
    >
      {t(`action.${action.kind}File`)}
    </Button>
  ));

  const isMoved = diff.originalPath !== null && diff.originalPath !== diff.path;
  const count = selection.ids.size;
  return (
    <div ref={container} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PanelHeader
        title={<FilePath path={diff.path} />}
        meta={
          <>
            {content.type === "text" && (
              <span
                className="tabular shrink-0 text-sm"
                role="img"
                aria-label={t("lines", { additions: model.additions, deletions: model.deletions })}
                title={t("lines", { additions: model.additions, deletions: model.deletions })}
              >
                <span className="text-added">+{model.additions}</span>{" "}
                <span className="text-removed">−{model.deletions}</span>
              </span>
            )}
            {meta}
          </>
        }
        actions={
          <>
            {headerActions}
            <DiffToolbar
              hasText={hasCode && !showsImage}
              canSplit={content.type === "text"}
              hasRoom={hasRoom}
              display={hasImage && hasCode ? display : undefined}
              onDisplayChange={setDisplay}
              isTooLongForColours={isTooLong}
            />
          </>
        }
      />
      {(isMoved || describeFacts(diff).length > 0) && (
        <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-line border-b px-pad py-1.5 text-sm">
          {isMoved && (
            <span className="min-w-0 text-muted [overflow-wrap:anywhere]">
              {t(diff.change === "copied" ? "facts.copiedFrom" : "facts.renamedFrom")}{" "}
              <span className="select-text text-fg">{displayPath(diff.originalPath ?? "")}</span>
            </span>
          )}
          <DiffFacts diff={diff} />
        </div>
      )}
      {hasCode && !showsImage && blocker && fileButtons.length > 0 && (
        <WholeFileOnly reason={blocker} buttons={fileButtons} isPartial={lineActions.length > 0} />
      )}
      {showsImage ? (
        sides === "loading" ? (
          <SkeletonRows />
        ) : (
          <>
            <ImageDiff key={diff.fingerprint} sides={sides} name={displayPath(diff.path)} />
            {!hasCode && fileButtons.length > 0 && (
              <div className="flex shrink-0 justify-end gap-2 border-line border-t bg-raised px-pad py-2">
                {fileButtons}
              </div>
            )}
          </>
        )
      ) : hasCode ? (
        <>
          {content.type === "combined" && <ConflictLegend />}
          <DiffGrid
            rows={rows}
            model={model}
            split={split}
            label={t("label", { path: displayPath(diff.path) })}
            preferences={preferences}
            syntax={syntax}
            selection={selection}
            onSelectionChange={lineActions.length > 0 ? state.select : undefined}
            actions={lineActions}
            busy={busy}
            onAct={act}
            onReveal={(gap, from) => void state.reveal(gap, from)}
            revealing={state.revealing}
            revealedLines={revealedLines}
            annotations={annotations}
            onAddComment={onAddComment}
          />
          {lineActions.length > 0 && (
            <>
              <output className="sr-only">
                {count > 0 ? t("selected", { count }) : state.dropped ? t("selectionDropped") : ""}
              </output>
              <SelectionBar
                count={count}
                actions={lineActions}
                busy={busy}
                onAction={(action) => act(action, toHunkSelections(model, selection.ids))}
                onClear={() => state.select(emptyLineSelection)}
              />
            </>
          )}
        </>
      ) : (
        <DiffState diff={diff} onLoadLarge={onLoadLarge} actions={fileButtons.length > 0 && fileButtons} />
      )}
    </div>
  );
}

function useWidth(element: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(MIN_SPLIT_WIDTH);
  useLayoutEffect(() => {
    const target = element.current;
    if (!target) return;
    const measure = () => setWidth(target.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    return () => observer.disconnect();
  }, [element]);
  return width;
}

/** Says why lines cannot be chosen, and offers what works instead. */
function WholeFileOnly({
  reason,
  buttons,
  isPartial,
}: {
  reason: Blocker;
  buttons: ReactNode;
  /** Some actions still accept lines. */
  isPartial: boolean;
}) {
  const { t } = useTranslation("diff");
  const setDiff = useSettings((state) => state.setDiff);
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-line border-b bg-canvas px-pad py-1.5 text-sm">
      <Info className="size-icon shrink-0 text-muted" aria-hidden />
      <p className="min-w-0 flex-1 basis-60 text-pretty text-muted">
        {!isPartial && <span className="font-medium text-fg">{t("blocked.title")} </span>}
        {t(`blocked.${reason}`)}
      </p>
      <span className="flex flex-wrap items-center gap-1.5">
        {reason === "whitespace" && (
          <Button size="sm" onClick={() => setDiff({ whitespace: "show" })}>
            {t("blocked.showWhitespace")}
          </Button>
        )}
        {buttons}
      </span>
    </div>
  );
}

function ConflictLegend() {
  const { t } = useTranslation("diff");
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-line border-b px-pad py-1.5 text-muted text-sm">
      <Explain className="basis-full">{t("conflictHelp")}</Explain>
      {originSwatches.map(([origin, className]) => (
        <span key={origin} className="flex items-center gap-1.5">
          <span aria-hidden className={`size-3 rounded-[3px] border border-line-control/60 ${className}`} />
          {t(`origin.${origin}`)}
        </span>
      ))}
    </div>
  );
}
