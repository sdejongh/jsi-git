import { Monitor, Moon, Sun } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";
import { Select } from "@/components/Select";
import { Segmented, Switch } from "@/components/Toggle";
import { frozenPreference } from "@/extensions/frozen";
import { useAppInfo } from "@/ipc/app";
import { type LanguageSetting, type Theme, useSettings } from "@/stores/settings";
import { ShortcutList } from "../shortcuts/CheatSheet";
import { ModePicker } from "./ModePicker";
import { SettingsSection } from "./SettingsSection";

export function ThemePicker({ className }: { className?: string }) {
  const { t } = useTranslation("settings");
  const theme = useSettings((state) => state.theme);
  const set = useSettings((state) => state.set);
  return (
    <Segmented<Theme>
      className={className}
      label={t("theme.label")}
      value={theme}
      onValueChange={(next) => set({ theme: next })}
      options={[
        { value: "light", label: t("theme.light"), icon: Sun },
        { value: "dark", label: t("theme.dark"), icon: Moon },
        { value: "system", label: t("theme.system"), icon: Monitor },
      ]}
    />
  );
}

export function LanguagePicker({ className, label }: { className?: string; label?: string }) {
  const { t } = useTranslation("settings");
  const language = useSettings((state) => state.language);
  const set = useSettings((state) => state.set);
  return (
    <Select<LanguageSetting>
      className={className}
      label={label}
      value={language}
      onValueChange={(next) => set({ language: next })}
      options={[
        { value: "system", label: t("language.system") },
        // Each language is written in itself, so it can be found by someone who does not read the others.
        { value: "en", label: "English" },
        { value: "fr", label: "Français" },
      ]}
    />
  );
}

export function AppearancePanel() {
  const { t } = useTranslation("settings");
  const { reduceMotion, dismissedTips, set } = useSettings();
  const { shown } = frozenPreference.use();
  return (
    <>
      <SettingsSection title={t("mode.label")} description={t("mode.help")}>
        <ModePicker />
      </SettingsSection>
      <SettingsSection title={t("theme.label")}>
        <ThemePicker />
      </SettingsSection>
      <SettingsSection title={t("comfort")}>
        <Field inline label={t("motion.label")} help={t("motion.help")}>
          <Switch checked={reduceMotion} onCheckedChange={(next) => set({ reduceMotion: next })} />
        </Field>
        <div className="mt-4 flex items-center justify-between gap-6">
          <div>
            <p className="font-medium">{t("tips.label")}</p>
            <p className="text-muted text-sm">{t("tips.help")}</p>
          </div>
          <Button size="sm" disabled={dismissedTips.length === 0} onClick={() => set({ dismissedTips: [] })}>
            {t("tips.reset")}
          </Button>
        </div>
      </SettingsSection>
      <SettingsSection title={t("frozen.title")}>
        <Field inline label={t("frozen.label")} help={t("frozen.help")}>
          <Switch checked={shown} onCheckedChange={(next) => frozenPreference.set({ shown: next })} />
        </Field>
      </SettingsSection>
    </>
  );
}

export function LanguagePanel() {
  const { t } = useTranslation("settings");
  return (
    <SettingsSection title={t("language.label")}>
      <Field label={t("language.field")} help={t("language.help")}>
        <LanguagePicker className="w-72" />
      </Field>
    </SettingsSection>
  );
}

export function ShortcutsPanel() {
  const { t } = useTranslation("settings");
  return (
    <SettingsSection title={t("shortcuts.label")} description={t("shortcuts.help")}>
      <ShortcutList />
    </SettingsSection>
  );
}

export function AboutPanel() {
  const { t } = useTranslation("settings");
  const { data } = useAppInfo();
  const rows: [string, string | undefined][] = [
    [t("about.version"), data?.version],
    [t("about.git"), data?.git.type === "found" ? data.git.version : undefined],
    [t("about.license"), "MIT"],
  ];
  return (
    <SettingsSection title="JSI Git" description={t("about.description")}>
      <dl className="max-w-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between border-line border-b py-2 last:border-0">
            <dt className="text-muted">{label}</dt>
            <dd className="select-text font-medium">{value ?? "…"}</dd>
          </div>
        ))}
      </dl>
    </SettingsSection>
  );
}
