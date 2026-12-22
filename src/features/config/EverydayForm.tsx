import { CornerUpLeft } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { SettingsSection } from "@/app/settings/SettingsSection";
import type { ConfigEntry } from "@/bindings/ConfigEntry";
import {
  Button,
  ErrorState,
  Field,
  IconButton,
  Input,
  Select,
  type SelectOption,
  SkeletonRows,
} from "@/components";
import { useConfigEntries } from "@/ipc/config";
import type { RepoId } from "@/ipc/types";
import { saveSetting } from "./actions";
import {
  type EverydaySetting,
  everyday,
  readValue,
  type SettingState,
  stateOf,
  textKey,
  toChoice,
  type UserScope,
} from "./everyday";

const inherit = "inherit";

/** The settings most people need, in plain words. Each is saved as soon as it is chosen. */
export function EverydayForm({ repoId, scope }: { repoId: RepoId | null; scope: UserScope }) {
  const { t } = useTranslation("config");
  const { data, error, refetch } = useConfigEntries(repoId);
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!data) return <SkeletonRows />;
  return everyday.map(({ id, settings }) => {
    const shown = settings.filter(({ userOnly }) => !userOnly || scope === "global");
    if (shown.length === 0) return null;
    return (
      <SettingsSection key={id} title={t(`group.${id}.title`)} description={t(`group.${id}.help`)}>
        <div className="flex flex-col gap-4 compact:gap-2.5">
          {shown.map((setting) => (
            <Setting key={setting.key} repoId={repoId} scope={scope} setting={setting} entries={data} />
          ))}
        </div>
      </SettingsSection>
    );
  });
}

interface SettingProps {
  repoId: RepoId | null;
  scope: UserScope;
  setting: EverydaySetting;
  entries: readonly ConfigEntry[];
}

function Setting({ repoId, scope, setting, entries }: SettingProps) {
  const { t } = useTranslation("config");
  const { key, values } = setting;
  const state = stateOf(entries, key, scope);
  const own = state.own.at(-1);
  const name = textKey(key);
  const save = (value: string | null) => saveSetting(repoId, scope, key, value);
  const answer = (value: string) => {
    const choice = toChoice(setting, value);
    if (!values?.includes(choice)) return value;
    // Those with only two answers are questions.
    return values.length === 2 ? t(choice === "true" ? "yes" : "no") : t(`everyday.${name}.${choice}`);
  };
  return (
    <Field
      inline
      label={t(`everyday.${name}.label`)}
      help={
        <>
          {t(`everyday.${name}.help`)} <code className="text-subtle text-xs">{key}</code>
          {state.hiddenBy && (
            <span className="block text-conflict">
              {t(`hidden.${state.hiddenBy.scope}`, { value: answer(readValue(state.hiddenBy)) })}
            </span>
          )}
        </>
      }
    >
      {values ? (
        <Choice setting={setting} state={state} answer={answer} onSave={save} />
      ) : (
        <Text
          key={own ? readValue(own) : ""}
          setting={setting}
          state={state}
          onSave={save}
          label={t(`everyday.${name}.label`)}
        />
      )}
    </Field>
  );
}

/** Says what applies when nothing is chosen in this scope. */
function useInherited(
  setting: EverydaySetting,
  { inherited }: SettingState,
  answer: (value: string) => string,
) {
  const { t } = useTranslation("config");
  if (inherited) return t(`inherited.${inherited.scope}`, { value: answer(readValue(inherited)) });
  if (setting.fallback !== undefined) return t("byDefault", { value: answer(setting.fallback) });
  return t("notSet");
}

function Choice({
  setting,
  state,
  answer,
  onSave,
}: {
  setting: EverydaySetting;
  state: SettingState;
  answer: (value: string) => string;
  onSave: (value: string | null) => Promise<boolean>;
}) {
  const own = state.own.at(-1);
  const value = own ? toChoice(setting, readValue(own)) : inherit;
  const inherited = useInherited(setting, state, answer);
  const known = setting.values ?? [];
  const options: SelectOption[] = [
    { value: inherit, label: inherited },
    // Something else written by hand stays available.
    ...(own && !known.includes(value) ? [...known, value] : known).map((option) => ({
      value: option,
      label: answer(option),
    })),
  ];
  return (
    <Select
      className="w-72 max-w-[50%] shrink-0"
      value={value}
      onValueChange={(next) => void onSave(next === inherit ? null : next)}
      options={options}
    />
  );
}

function Text({
  setting,
  state,
  label,
  onSave,
}: {
  setting: EverydaySetting;
  state: SettingState;
  label: string;
  onSave: (value: string | null) => Promise<boolean>;
}): ReactNode {
  const { t } = useTranslation("config");
  const own = state.own.at(-1);
  const saved = own ? readValue(own) : "";
  const [value, setValue] = useState(saved);
  const inherited = useInherited(setting, state, (text) => text);
  const next = value.trim();
  const isWrong = setting.key === "user.email" && next !== "" && !/^[^\s<>@]+@[^\s<>@]+$/.test(next);
  const isChanged = next !== saved;
  return (
    <form
      className="flex w-72 max-w-[50%] shrink-0 flex-col items-end gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (isChanged && !isWrong) void onSave(next === "" ? null : next);
      }}
    >
      <div className="flex w-full items-center gap-1">
        <Input
          mono={setting.mono}
          value={value}
          placeholder={inherited}
          aria-invalid={isWrong}
          onChange={(event) => setValue(event.target.value)}
        />
        {own && !isChanged && (
          <IconButton
            icon={CornerUpLeft}
            label={t("reset", { name: label, value: inherited })}
            onClick={() => void onSave(null)}
          />
        )}
      </div>
      {isWrong && (
        <p role="alert" className="text-danger text-sm">
          {t("wrongEmail")}
        </p>
      )}
      {isChanged && !isWrong && (
        <div className="flex gap-2">
          <Button size="sm" onClick={() => setValue(saved)}>
            {t("cancel")}
          </Button>
          <Button size="sm" type="submit" variant="primary" aria-label={t("saveNamed", { name: label })}>
            {t("save")}
          </Button>
        </div>
      )}
    </form>
  );
}
