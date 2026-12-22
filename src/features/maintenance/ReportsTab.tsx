import { FileText, FolderArchive } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SettingsSection } from "@/app/settings/SettingsSection";
import { Banner, Button, Checkbox, DirectoryField, formatCommand, isAbsolutePath, toast } from "@/components";
import { runOperation } from "@/extensions";
import { copyText } from "@/extensions/clipboard";
import { writeBugReport, writeDiagnosis } from "@/ipc/maint";
import type { RepoId } from "@/ipc/types";

/** Files to join to a question about git. They stay on this computer until the user sends them. */
export function ReportsTab({ repoId }: { repoId: RepoId }) {
  const { t } = useTranslation("maintenance");
  const [directory, setDirectory] = useState("");
  const [includeRepository, setIncludeRepository] = useState(false);
  const isReady = isAbsolutePath(directory);
  const write = async (command: string, run: (opId: string) => Promise<string>) => {
    const path = await runOperation({ repoId, title: t("reports.running"), command, run, refresh: [] });
    if (!path) return;
    toast({
      tone: "success",
      title: t("reports.done"),
      description: path,
      action: { label: t("reports.copy"), onSelect: () => void copyText(path) },
    });
  };
  const folder = directory.trim();
  return (
    <div className="mx-auto w-full max-w-[820px] p-pad">
      <div className="mb-8 compact:mb-5">
        <DirectoryField
          label={t("reports.directory")}
          help={t("reports.directoryHelp")}
          value={directory}
          onChange={setDirectory}
        />
      </div>
      <SettingsSection title={t("reports.bug")} description={t("reports.bugHelp")}>
        <Button
          icon={FileText}
          disabled={!isReady}
          onClick={() =>
            void write(formatCommand("bugreport", "--output-directory", folder), () =>
              writeBugReport(repoId, folder),
            )
          }
        >
          {t("reports.bugWrite")}
        </Button>
      </SettingsSection>
      <SettingsSection title={t("reports.diagnose")} description={t("reports.diagnoseHelp")}>
        <div className="flex flex-col items-start gap-3">
          <Checkbox
            checked={includeRepository}
            onCheckedChange={setIncludeRepository}
            label={t("reports.include")}
          />
          {includeRepository && (
            <Banner tone="warning" className="rounded-control" title={t("reports.secret")}>
              {t("reports.secretHelp")}
            </Banner>
          )}
          <Button
            icon={FolderArchive}
            disabled={!isReady}
            onClick={() =>
              void write(
                formatCommand(
                  "diagnose",
                  "--output-directory",
                  folder,
                  `--mode=${includeRepository ? "all" : "stats"}`,
                ),
                (opId) => writeDiagnosis(repoId, folder, includeRepository, opId),
              )
            }
          >
            {t("reports.diagnoseWrite")}
          </Button>
        </div>
      </SettingsSection>
    </div>
  );
}
