import { ArrowRight, Check } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, cn, Explain } from "@/components";
import { sideClass } from "../colors";
import { type SimpleChoice, storyOf } from "../model/regions";
import { type OperationInfo, sides } from "../model/sides";
import { SideTitle } from "../SideLegend";
import { BaseStrip } from "./BaseStrip";
import { type ChoiceProps, ConflictPips, ConflictStepper } from "./ChoiceBar";
import { ResultPane } from "./ResultPane";
import { nearLines, Snippet } from "./Snippet";
import { textsOf } from "./tracking";
import { usePaneLayout } from "./usePanes";

/** Guided: one conflict at a time, both versions explained, then the result to check. */
export function GuidedLayout({ session, snapshot, names, info }: ChoiceProps & { info: OperationInfo }) {
  const { t } = useTranslation("conflicts");
  const [isBaseShown, setBaseShown] = useState(false);
  const layout = usePaneLayout(session, snapshot, false);
  const { active, tracked, remaining } = snapshot;
  const conflict = session.conflict();
  const current = tracked[active]?.type ?? "unresolved";
  if (!conflict) return null;
  const texts = textsOf(session.state);
  const before = nearLines(texts[active] ?? "", "before");
  const after = nearLines(texts[active + 1] ?? "", "after");
  const values = { ours: names.ours.short, theirs: names.theirs.short };
  const others: { id: SimpleChoice; label: string; isOff?: boolean }[] = [
    { id: "oursThenTheirs", label: t("choice.oursThenTheirs", values) },
    { id: "theirsThenOurs", label: t("choice.theirsThenOurs", values) },
    { id: "neither", label: t("choice.neither") },
    { id: "base", label: t("choice.base"), isOff: conflict.base === null },
  ];
  return (
    <div className="@container flex min-h-0 flex-1 flex-col overflow-auto">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 px-pad pt-2.5">
        <ConflictStepper session={session} snapshot={snapshot} />
        <ConflictPips session={session} snapshot={snapshot} />
        {current !== "unresolved" && remaining > 0 && (
          <Button
            size="sm"
            variant="primary"
            icon={ArrowRight}
            className="ml-auto"
            onClick={() => session.goToOpen()}
          >
            {t("step.nextOpen")}
          </Button>
        )}
      </div>
      <p className="shrink-0 text-pretty px-pad pt-1.5">{t(`story.${storyOf(conflict)}`, values)}</p>

      <div className="grid shrink-0 grid-cols-1 gap-3 px-pad pt-3 @min-[560px]:min-h-44 @min-[560px]:flex-[3_1_0] @min-[560px]:grid-cols-2">
        {sides.map((side) => {
          const isKept = current === side;
          return (
            <section
              key={side}
              aria-label={names[side].full}
              className={cn(
                // Narrow: the button goes next to the name, to leave the height to the text.
                "grid min-w-0 grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_minmax(0,1fr)] overflow-hidden rounded-panel border bg-surface",
                "@min-[560px]:min-h-40 @min-[560px]:grid-cols-1 @min-[560px]:grid-rows-[auto_minmax(0,1fr)_auto]",
                isKept ? ["border-2", sideClass[side].border] : "border-line",
              )}
            >
              <SideTitle
                side={side}
                info={info}
                names={names}
                className={cn("px-3.5 py-2", sideClass[side].soft)}
              />
              <Snippet
                conflict={conflict}
                side={side}
                before={before}
                after={after}
                label={t("side.label", { name: names[side].short })}
              />
              <div
                className={cn(
                  "col-start-2 row-start-1 flex items-center px-2",
                  "@min-[560px]:col-start-1 @min-[560px]:row-start-3 @min-[560px]:border-line @min-[560px]:border-t @min-[560px]:bg-surface @min-[560px]:py-2",
                  sideClass[side].soft,
                )}
              >
                <Button
                  className="w-full min-w-0 @max-[559px]:h-8 @max-[559px]:px-3"
                  aria-label={t(isKept ? "choice.kept" : "choice.keep", { name: names[side].short })}
                  variant={current === "unresolved" ? "primary" : "secondary"}
                  icon={isKept ? Check : undefined}
                  aria-pressed={isKept}
                  onClick={() => session.choose(side)}
                >
                  <span className="@min-[560px]:hidden">{t(isKept ? "side.kept" : "side.keep")}</span>
                  <span className="hidden truncate @min-[560px]:inline">
                    {t(isKept ? "choice.kept" : "choice.keep", { name: names[side].short })}
                  </span>
                </Button>
              </div>
            </section>
          );
        })}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-pad pt-2.5">
        <span className="mr-1 text-muted text-sm">{t("choice.or")}</span>
        {others.map(({ id, label, isOff }) => (
          <Button
            key={id}
            size="sm"
            disabled={isOff}
            aria-pressed={current === id}
            icon={current === id ? Check : undefined}
            className={cn("max-w-72 shrink", current === id && "border-accent bg-accent-soft")}
            onClick={() => session.choose(id)}
          >
            <span className="truncate">{label}</span>
          </Button>
        ))}
        <Button size="sm" onClick={() => session.editByHand()}>
          {t("choice.custom")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setBaseShown(!isBaseShown)}
          aria-expanded={isBaseShown}
        >
          {t(isBaseShown ? "base.hide" : "base.show")}
        </Button>
      </div>
      {isBaseShown && (
        <BaseStrip
          conflict={conflict}
          className="mx-pad mt-2.5 shrink-0 rounded-control border border-line bg-sunken"
        />
      )}

      <section
        aria-label={t("result.title")}
        className="mt-3 flex min-h-48 flex-[2_1_0] shrink-0 flex-col border-line border-t bg-surface"
      >
        <div className="flex shrink-0 items-baseline gap-2.5 px-pad pt-2 pb-1.5">
          <h3 className="font-semibold">{t("result.title")}</h3>
          <Explain>{t("result.help")}</Explain>
        </div>
        <div className="min-h-0 flex-1">
          <ResultPane session={session} names={names} layout={layout} />
        </div>
      </section>
    </div>
  );
}
