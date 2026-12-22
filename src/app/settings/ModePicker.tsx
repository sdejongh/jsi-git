import { RadioGroup } from "radix-ui";
import { useTranslation } from "react-i18next";
import { cn } from "@/components/cn";
import { type Mode, modes, useResolvedTheme, useSettings } from "@/stores/settings";

/** Chooses the mode from live miniatures, which use the real tokens of each mode. */
export function ModePicker() {
  const { t } = useTranslation("settings");
  const mode = useSettings((state) => state.mode);
  const set = useSettings((state) => state.set);
  const theme = useResolvedTheme();
  return (
    <RadioGroup.Root
      value={mode}
      onValueChange={(next) => set({ mode: next as Mode })}
      aria-label={t("mode.label")}
      className="grid grid-cols-3 gap-4 max-[900px]:gap-2.5"
    >
      {modes.map((option) => (
        <RadioGroup.Item
          key={option}
          value={option}
          className="group flex flex-col rounded-panel border border-line bg-raised p-2 text-left outline-offset-2 transition-colors hover:border-line-control data-[state=checked]:border-accent-text data-[state=checked]:ring-1 data-[state=checked]:ring-accent-text"
        >
          <span
            data-mode={option}
            data-theme={theme}
            aria-hidden
            className="block aspect-[8/5] w-full overflow-hidden rounded-[6px] border border-line bg-canvas"
          >
            <Miniature mode={option} />
          </span>
          <span className="mt-2.5 flex items-center gap-2 px-1 font-semibold">
            <span className="flex size-4 shrink-0 items-center justify-center rounded-full border border-line-control group-data-[state=checked]:border-accent-text">
              <RadioGroup.Indicator className="size-2 rounded-full bg-accent-text" />
            </span>
            {t(`mode.${option}.title`)}
          </span>
          <span className="mt-0.5 block text-pretty px-1 pb-1 text-muted text-sm">
            {t(`mode.${option}.help`)}
          </span>
        </RadioGroup.Item>
      ))}
    </RadioGroup.Root>
  );
}

function Bar({ className }: { className?: string }) {
  return <span className={cn("block h-[3px] rounded-full bg-subtle/45", className)} />;
}

const dense = Array.from({ length: 9 }, (_, i) => `${[70, 52, 84, 44, 63, 78, 36, 58, 72][i]}%`);

function Miniature({ mode }: { mode: Mode }) {
  if (mode === "guided") {
    return (
      <span className="flex h-full">
        <span className="flex w-[24%] flex-col gap-[7px] bg-chrome p-[6px]">
          <Bar className="w-2/3 bg-chrome-fg/70" />
          <span className="flex h-[11px] items-center rounded-[3px] bg-chrome-active px-1">
            <Bar className="w-3/4 bg-chrome-fg/60" />
          </span>
          <Bar className="mx-1 w-1/2 bg-chrome-muted/50" />
          <Bar className="mx-1 w-3/5 bg-chrome-muted/50" />
        </span>
        <span className="flex flex-1 flex-col">
          <span className="flex h-[20%] items-center gap-[5px] border-line border-b bg-surface px-[7px]">
            <Bar className="w-[22%] bg-fg/70" />
            <span className="h-[9px] w-[26%] rounded-[3px] bg-accent" />
          </span>
          <span className="flex flex-1">
            <span className="flex w-[42%] flex-col gap-[4px] border-line border-r p-[5px]">
              <span className="h-[12px] rounded-[3px] bg-selected" />
              <span className="h-[12px] rounded-[3px] bg-sunken" />
              <span className="h-[12px] rounded-[3px] bg-sunken" />
            </span>
            <span className="flex flex-1 flex-col gap-[5px] bg-surface p-[7px]">
              <Bar className="w-4/5" />
              <Bar className="w-3/5 bg-added/70" />
              <Bar className="w-2/3 bg-removed/70" />
            </span>
          </span>
        </span>
      </span>
    );
  }
  if (mode === "compact") {
    return (
      <span className="flex h-full">
        <span className="flex w-[7%] flex-col items-center gap-[4px] bg-chrome pt-[5px]">
          {["a", "b", "c", "d", "e"].map((key) => (
            <span key={key} className="size-[5px] rounded-[1px] bg-chrome-muted/60 first:bg-chrome-fg" />
          ))}
        </span>
        {["w-[17%] bg-chrome", "w-[24%]", "w-[30%]", "flex-1 bg-surface"].map((pane, i) => (
          <span
            key={pane}
            className={cn("flex flex-col gap-[4.5px] border-line border-l px-[4px] pt-[6px]", pane)}
          >
            {dense.map((width, row) => (
              <span
                key={width}
                className={cn("block h-[2px] rounded-full", row === 1 && i < 3 ? "bg-fg" : "bg-subtle/45")}
                style={{ width: i % 2 ? width : dense[(row + 3) % 9] }}
              />
            ))}
          </span>
        ))}
      </span>
    );
  }
  return (
    <span className="flex h-full">
      <span className="flex w-[9%] flex-col items-center gap-[4px] bg-chrome pt-[6px]">
        <span className="size-[8px] rounded-[2px] bg-lane-1" />
        <span className="size-[8px] rounded-[2px] bg-lane-3" />
        <span className="size-[8px] rounded-[2px] bg-lane-2" />
        <span className="size-[8px] rounded-[2px] bg-lane-4" />
      </span>
      <span className="flex w-[19%] flex-col gap-[6px] border-chrome-line border-l bg-chrome p-[5px]">
        <Bar className="w-4/5 bg-chrome-fg/70" />
        <Bar className="w-3/5 bg-chrome-muted/60" />
        <Bar className="w-2/3 bg-chrome-muted/60" />
        <Bar className="w-1/2 bg-chrome-muted/60" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="h-[17%] bg-chrome" />
        <svg viewBox="0 0 100 66" className="min-h-0 flex-1" preserveAspectRatio="xMidYMid slice">
          <title>{mode}</title>
          <g fill="none" strokeWidth="1.8">
            <path d="M12 0V66" stroke="var(--lane-1)" />
            <path d="M12 58C12 50 24 54 24 46V24C24 16 12 20 12 12" stroke="var(--lane-3)" />
            <path d="M24 46C24 40 36 42 36 36V0" stroke="var(--lane-2)" />
          </g>
          {[
            [12, 6, 1],
            [36, 16, 2],
            [24, 28, 3],
            [12, 38, 1],
            [24, 46, 3],
            [12, 58, 1],
          ].map(([x, y, lane]) => (
            <g key={y}>
              <circle cx={x} cy={y} r="3" fill={`var(--lane-${lane})`} />
              <rect
                x="48"
                y={(y ?? 0) - 1.2}
                width={26 + ((y ?? 0) % 17)}
                height="2.4"
                rx="1.2"
                fill="var(--fg-subtle)"
                opacity=".5"
              />
            </g>
          ))}
        </svg>
      </span>
    </span>
  );
}
