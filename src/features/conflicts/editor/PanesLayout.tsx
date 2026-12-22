import { Eye, EyeOff, FileCheck2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn, IconButton, Pane, PaneGroup, PaneSeparator } from "@/components";
import { sideClass } from "../colors";
import type { OperationInfo, Side } from "../model/sides";
import { SideTitle } from "../SideLegend";
import { BaseStrip } from "./BaseStrip";
import { ChoiceBar, type ChoiceProps, ConflictPips, ConflictStepper } from "./ChoiceBar";
import { ResultPane } from "./ResultPane";
import { SidePane } from "./SidePane";
import { usePaneLayout, useSyncedScroll } from "./usePanes";

/** The three texts at once. Compact: side by side. Visual: both versions above the result. */
export function PanesLayout({
  session,
  snapshot,
  names,
  info,
  mode,
}: ChoiceProps & { info: OperationInfo; mode: "compact" | "visual" }) {
  const { t } = useTranslation("conflicts");
  const [isBaseShown, setBaseShown] = useState(false);
  const layout = usePaneLayout(session, snapshot, true);
  const register = useSyncedScroll();
  const separator = <PaneSeparator label={t("resize")} />;

  const sidePane = (side: Side) => (
    <Pane id={side} minSize={120} className="bg-surface">
      <Heading className={sideClass[side].soft}>
        <SideTitle side={side} info={info} names={names} className="text-sm" />
      </Heading>
      <Fill>
        <SidePane
          session={session}
          snapshot={snapshot}
          side={side}
          names={names}
          layout={layout}
          onView={register[side]}
        />
      </Fill>
    </Pane>
  );
  const result = (
    <Pane id="result" minSize={140} className="bg-surface">
      <Heading className="bg-sunken">
        <FileCheck2 className="size-icon shrink-0 text-muted" aria-hidden />
        <span className="truncate font-semibold text-sm">{t("result.title")}</span>
      </Heading>
      <Fill>
        <ResultPane session={session} names={names} layout={layout} onView={register.result} />
      </Fill>
    </Pane>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-line border-b px-pad py-1.5 compact:py-1">
        <ConflictStepper session={session} snapshot={snapshot} />
        {mode === "visual" && <ConflictPips session={session} snapshot={snapshot} />}
        <IconButton
          icon={isBaseShown ? EyeOff : Eye}
          size="sm"
          label={t(isBaseShown ? "base.hide" : "base.show")}
          pressed={isBaseShown}
          onClick={() => setBaseShown(!isBaseShown)}
        />
        <ChoiceBar session={session} snapshot={snapshot} names={names} />
      </div>
      {isBaseShown && (
        <BaseStrip conflict={session.conflict()} className="shrink-0 border-line border-b bg-sunken" />
      )}
      {mode === "compact" ? (
        <PaneGroup id="compact.conflicts.panes" className="min-h-0 flex-1">
          {sidePane("ours")}
          {separator}
          {result}
          {separator}
          {sidePane("theirs")}
        </PaneGroup>
      ) : (
        <PaneGroup id="visual.conflicts.rows" orientation="vertical" className="min-h-0 flex-1">
          <Pane id="sides" minSize={120}>
            <PaneGroup id="visual.conflicts.sides" className="min-h-0 flex-1">
              {sidePane("ours")}
              {separator}
              {sidePane("theirs")}
            </PaneGroup>
          </Pane>
          {separator}
          {result}
        </PaneGroup>
      )}
    </div>
  );
}

const Heading = ({ className, children }: { className?: string; children: ReactNode }) => (
  <div
    className={cn(
      "flex h-control shrink-0 items-center gap-1.5 border-line border-b px-3 compact:px-2",
      className,
    )}
  >
    {children}
  </div>
);

const Fill = ({ children }: { children: ReactNode }) => <div className="min-h-0 flex-1">{children}</div>;
