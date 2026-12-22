import { ChevronDown, ChevronUp, Eye, EyeOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, cn, IconButton, Kbd, Menu, type MenuEntry, Tooltip } from "@/components";
import { useSettings } from "@/stores/settings";
import { sideClass } from "../colors";
import type { ChoiceType, SimpleChoice } from "../model/regions";
import { type Side, sides } from "../model/sides";
import type { SideNames } from "../names";
import type { ConflictSession, SessionView } from "./session";
import { bindings } from "./shortcuts";

export interface ChoiceProps {
  session: ConflictSession;
  snapshot: SessionView;
  names: SideNames;
}

/** Previous, next, and where the conflict on screen stands. */
export function ConflictStepper({
  session,
  snapshot: { tracked, active },
  children,
}: Pick<ChoiceProps, "session" | "snapshot"> & { children?: React.ReactNode }) {
  const { t } = useTranslation("conflicts");
  const count = tracked.length;
  return (
    <div className="flex items-center gap-1">
      <IconButton
        icon={ChevronUp}
        size="sm"
        label={t("step.previous")}
        shortcut={bindings.previous}
        disabled={count < 2}
        onClick={() => session.move(-1)}
      />
      <IconButton
        icon={ChevronDown}
        size="sm"
        label={t("step.next")}
        shortcut={bindings.next}
        disabled={count < 2}
        onClick={() => session.move(1)}
      />
      <span className="tabular whitespace-nowrap px-1 font-medium" aria-live="polite">
        {t("step.position", { number: active + 1, count })}
      </span>
      {children}
    </div>
  );
}

/** One mark for each conflict of the file, filled once it has a choice. */
export function ConflictPips({ session, snapshot }: Pick<ChoiceProps, "session" | "snapshot">) {
  const { t } = useTranslation("conflicts");
  const { tracked, active } = snapshot;
  if (tracked.length < 2 || tracked.length > 24) return null;
  return (
    <div className="flex flex-wrap items-center">
      {tracked.map(({ type }, i) => {
        const isOpen = type === "unresolved";
        const label = t(isOpen ? "step.goToOpen" : "step.goToDone", { number: i + 1 });
        return (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: conflicts have no other identity than their order
            key={i}
            type="button"
            aria-label={label}
            aria-current={i === active ? "step" : undefined}
            title={label}
            onClick={() => session.goTo(i)}
            className="group flex size-6 items-center justify-center rounded-full"
          >
            <span
              className={cn(
                "size-2.5 rounded-full border-2 transition-transform group-hover:scale-125",
                isOpen ? "border-conflict" : "border-added bg-added",
                i === active && "outline-2 outline-focus outline-offset-2",
              )}
            />
          </button>
        );
      })}
    </div>
  );
}

/** The other ways to settle a conflict than keeping one side. */
function useOtherChoices({ session, snapshot, names }: ChoiceProps): MenuEntry[] {
  const { t } = useTranslation("conflicts");
  const current = snapshot.tracked[snapshot.active]?.type;
  const values = { ours: names.ours.short, theirs: names.theirs.short };
  const entry = (id: SimpleChoice, label: string, disabled = false): MenuEntry => ({
    id,
    label,
    disabled,
    checked: current === id,
    shortcut: bindings[id],
    onSelect: () => session.choose(id),
  });
  return [
    entry("oursThenTheirs", t("choice.oursThenTheirs", values)),
    entry("theirsThenOurs", t("choice.theirsThenOurs", values)),
    entry("neither", t("choice.neither")),
    entry("base", t("choice.base"), session.conflict()?.base === null),
  ];
}

/** Every choice for the conflict on screen, in one row. */
export function ChoiceBar({
  isBaseShown,
  onToggleBase,
  ...props
}: ChoiceProps & { isBaseShown: boolean; onToggleBase: () => void }) {
  const { session, snapshot, names } = props;
  const { t } = useTranslation("conflicts");
  const isCompact = useSettings((state) => state.mode === "compact");
  const current = snapshot.tracked[snapshot.active]?.type ?? "unresolved";
  const others = useOtherChoices(props);
  const isOther = others.some((item) => "checked" in item && item.checked);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {sides.map((side) => (
        <KeepButton
          key={side}
          side={side}
          current={current}
          names={names}
          withKey={isCompact}
          session={session}
        />
      ))}
      <Menu
        trigger={
          <Button size="sm" aria-pressed={isOther} className={cn(isOther && "border-accent")}>
            {isOther ? t(`choice.short.${current}`) : t("choice.others")}
            <ChevronDown className="size-3.5" aria-hidden />
          </Button>
        }
        entries={others}
      />
      <Button size="sm" variant="ghost" onClick={() => session.editByHand()}>
        {t("choice.custom")}
      </Button>
      <IconButton
        icon={isBaseShown ? EyeOff : Eye}
        size="sm"
        label={t(isBaseShown ? "base.hide" : "base.show")}
        pressed={isBaseShown}
        onClick={onToggleBase}
      />
    </div>
  );
}

function KeepButton({
  side,
  current,
  names,
  withKey,
  session,
}: {
  side: Side;
  current: ChoiceType;
  names: SideNames;
  withKey: boolean;
  session: ConflictSession;
}) {
  const { t } = useTranslation("conflicts");
  const isKept = current === side;
  return (
    <Tooltip content={names[side].full} shortcut={bindings[side]}>
      <Button
        size="sm"
        aria-pressed={isKept}
        className={cn(
          "max-w-64 shrink",
          isKept && ["font-semibold", sideClass[side].soft, sideClass[side].border],
        )}
        onClick={() => session.choose(side)}
      >
        <span className={cn("size-2 shrink-0 rounded-full bg-current", sideClass[side].ink)} aria-hidden />
        <span className="truncate">{t("choice.keep", { name: names[side].short })}</span>
        {withKey && <Kbd binding={bindings[side]} className="max-[1100px]:hidden" />}
      </Button>
    </Tooltip>
  );
}
