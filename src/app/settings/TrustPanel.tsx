import { useTranslation } from "react-i18next";
import { Button } from "@/components/Button";
import { toast } from "@/components/Toast";
import { guard } from "@/extensions/actions";
import { distrustFolder, useRegistry } from "@/ipc/repo";
import { SettingsSection } from "./SettingsSection";

/** The folders where git can run the programs of the repository. */
export function TrustPanel() {
  const { t } = useTranslation("settings");
  const { trustedFolders } = useRegistry().data;
  const stop = (path: string) =>
    guard(null, async () => {
      await distrustFolder(path);
      toast({ title: t("trust.stopped"), description: path });
    });
  return (
    <SettingsSection title={t("trust.label")} description={t("trust.help")}>
      {trustedFolders.length === 0 ? (
        <p className="text-subtle">{t("trust.none")}</p>
      ) : (
        <ul>
          {trustedFolders.map((path) => (
            <li key={path} className="flex items-center gap-4 border-line border-b py-2 last:border-0">
              <code className="min-w-0 flex-1 select-text break-all text-sm">{path}</code>
              <Button size="sm" aria-label={t("trust.stopNamed", { path })} onClick={() => void stop(path)}>
                {t("trust.stop")}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}
