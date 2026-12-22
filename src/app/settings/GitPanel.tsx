import { Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, IconButton } from "@/components/Button";
import { Field } from "@/components/Field";
import { Input } from "@/components/Input";
import { Select } from "@/components/Select";
import { Switch } from "@/components/Toggle";
import { guard } from "@/extensions/actions";
import { detectGit, useAppInfo } from "@/ipc/app";
import { forgetCredential, useCredentials } from "@/ipc/credential";
import { useSettings } from "@/stores/settings";
import { SettingsSection } from "./SettingsSection";

const intervals = [5, 10, 30, 60, 180];

/** The git program, the regular fetch, and the remembered sign-ins. */
export function GitPanel() {
  const { t } = useTranslation("settings");
  const { fetch, update } = useSettings();
  const change = (values: Partial<typeof fetch>) => void guard(null, () => update({ fetch: values }));
  // A value written by hand in the file stays available.
  const options = [...new Set([...intervals, fetch.intervalMinutes])].sort((a, b) => a - b);
  return (
    <>
      <SettingsSection title={t("fetch.label")} description={t("fetch.help")}>
        <div className="flex flex-col gap-4">
          <Field inline label={t("fetch.automatic")}>
            <Switch checked={fetch.automatic} onCheckedChange={(automatic) => change({ automatic })} />
          </Field>
          <Field inline label={t("fetch.interval")}>
            <Select<string>
              className="w-48"
              disabled={!fetch.automatic}
              value={String(fetch.intervalMinutes)}
              onValueChange={(value) => change({ intervalMinutes: Number(value) })}
              options={options.map((count) => ({
                value: String(count),
                label: t("fetch.minutes", { count }),
              }))}
            />
          </Field>
          <Field inline label={t("fetch.prune")} help={t("fetch.pruneHelp")}>
            <Switch checked={fetch.prune} onCheckedChange={(prune) => change({ prune })} />
          </Field>
        </div>
      </SettingsSection>
      <Program />
      <Credentials />
    </>
  );
}

function Program() {
  const { t } = useTranslation("settings");
  const { tools, update } = useSettings();
  const git = useAppInfo().data?.git;
  const [path, setPath] = useState(tools.gitPath ?? "");
  const gitPath = path.trim() || null;
  const apply = () =>
    guard(null, async () => {
      await update({ tools: { gitPath } });
      await detectGit();
    });
  return (
    <SettingsSection title={t("git.program")}>
      <Field
        label={t("git.path")}
        help={git?.type === "found" ? t("git.used", { version: git.version, path: git.path }) : undefined}
      >
        <div className="flex gap-2">
          <Input
            mono
            value={path}
            placeholder={t("git.automatic")}
            onChange={(e) => setPath(e.target.value)}
          />
          <Button disabled={gitPath === tools.gitPath} onClick={() => void apply()}>
            {t("git.apply")}
          </Button>
        </div>
      </Field>
    </SettingsSection>
  );
}

function Credentials() {
  const { t } = useTranslation("settings");
  const { data = [], refetch } = useCredentials();
  return (
    <SettingsSection title={t("credentials.label")} description={t("credentials.help")}>
      {data.length === 0 ? (
        <p className="text-subtle">{t("credentials.none")}</p>
      ) : (
        <ul className="divide-y divide-line">
          {data.map((credential) => (
            <li key={`${credential.kind}:${credential.target}`} className="flex items-center gap-3 py-1.5">
              <span className="w-32 shrink-0 text-muted text-sm">{t(`credentials.${credential.kind}`)}</span>
              <code className="min-w-0 flex-1 select-text truncate">{credential.target}</code>
              <IconButton
                size="sm"
                icon={Trash2}
                label={t("credentials.forget")}
                onClick={() =>
                  void guard(null, async () => {
                    await forgetCredential(credential);
                    await refetch();
                  })
                }
              />
            </li>
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}
