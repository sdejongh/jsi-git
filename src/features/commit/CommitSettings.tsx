import { useTranslation } from "react-i18next";
import { SettingsSection } from "@/app/settings/SettingsSection";
import { Explain, Field, Select, Switch } from "@/components";
import { commitPreferences } from "./store";

export function CommitSettings() {
  const { t } = useTranslation("commit");
  const { whenNothingStaged, signoff, pushes } = commitPreferences.use();
  const { set } = commitPreferences;
  return (
    <SettingsSection title={t("settings.title")}>
      <div className="flex flex-col gap-5 compact:gap-3">
        <Field inline label={t("settings.nothingStaged")} help={t("settings.nothingStagedHelp")}>
          <Select<typeof whenNothingStaged>
            className="w-60 shrink-0"
            value={whenNothingStaged}
            onValueChange={(value) => set({ whenNothingStaged: value })}
            options={[
              { value: "wait", label: t("settings.wait") },
              { value: "commitAll", label: t("settings.commitAll") },
            ]}
          />
        </Field>
        <Explain>{t("settings.guided")}</Explain>
        <Field inline label={t("settings.pushes")} help={t("settings.pushesHelp")}>
          <Switch checked={pushes} onCheckedChange={(value) => set({ pushes: value })} />
        </Field>
        <Field inline label={t("settings.signoff")} help={t("options.signoffHelp")}>
          <Switch checked={signoff} onCheckedChange={(value) => set({ signoff: value })} />
        </Field>
      </div>
    </SettingsSection>
  );
}
