import { useTranslation } from "react-i18next";
import type { EmptyCommits } from "@/bindings/EmptyCommits";
import type { RebaseOptions } from "@/bindings/RebaseOptions";
import { Checkbox, Disclosure, Field, Input, Select } from "@/components";

type Dates = "keep" | "author" | "now";
const datesOf = ({ committerDateIsAuthorDate, resetAuthorDate }: RebaseOptions): Dates =>
  resetAuthorDate ? "now" : committerDateIsAuthorDate ? "author" : "keep";

export interface OptionsFormProps {
  value: RebaseOptions;
  onChange: (options: RebaseOptions) => void;
  /** Commands are steps of their own in a plan. */
  isPlan: boolean;
}

type Flag =
  | "autostash"
  | "autosquash"
  | "rebaseMerges"
  | "updateRefs"
  | "signoff"
  | "force"
  | "forkPoint"
  | "reapplyCherryPicks"
  | "noVerify";

/** The options of a rebase, each with what it changes. */
export function OptionsForm({ value, onChange, isPlan }: OptionsFormProps) {
  const { t } = useTranslation("rebase");
  const set = (options: RebaseOptions) => onChange({ ...value, ...options });
  const flag = (name: Flag) => (
    <Checkbox
      key={name}
      checked={value[name] ?? false}
      onCheckedChange={(checked) => set({ [name]: checked })}
      label={t(`option.${name}`)}
      help={t(`option.${name}Help`)}
    />
  );
  return (
    <div className="flex flex-col gap-3">
      {(["autostash", "updateRefs", "rebaseMerges", "autosquash"] as const).map(flag)}
      <Disclosure title={t("option.more")}>
        <Field label={t("option.dates")} inline>
          <Select<Dates>
            value={datesOf(value)}
            onValueChange={(dates) =>
              set({ committerDateIsAuthorDate: dates === "author", resetAuthorDate: dates === "now" })
            }
            options={(["keep", "author", "now"] as const).map((dates) => ({
              value: dates,
              label: t(`dates.${dates}`),
              description: t(`dates.${dates}Help`),
            }))}
            className="w-64"
          />
        </Field>
        <Field label={t("option.empty")} help={t("option.emptyHelp")} inline>
          <Select<EmptyCommits>
            value={value.empty ?? "skip"}
            onValueChange={(empty) => set({ empty })}
            options={(["skip", "keep", "stop"] as const).map((empty) => ({
              value: empty,
              label: t(`empty.${empty}`),
            }))}
            className="w-44"
          />
        </Field>
        {(["signoff", "force", "reapplyCherryPicks", "forkPoint", "noVerify"] as const).map(flag)}
        {!isPlan && (
          <Field label={t("option.exec")} help={t("option.execHelp")} optional>
            <Input
              mono
              value={value.exec?.[0] ?? ""}
              placeholder={t("step.commandExample")}
              onChange={(event) => set({ exec: event.target.value.trim() ? [event.target.value] : [] })}
            />
          </Field>
        )}
      </Disclosure>
    </div>
  );
}
