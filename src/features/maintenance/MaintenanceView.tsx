import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Tabs } from "@/components";
import type { ViewProps } from "@/extensions";
import { useViewPreference } from "@/stores/settings";
import { AutomaticTab } from "./AutomaticTab";
import { IntegrityTab } from "./IntegrityTab";
import { LargestTab } from "./LargestTab";
import { OverviewTab } from "./OverviewTab";
import { ReportsTab } from "./ReportsTab";
import { StepsTab } from "./StepsTab";

const tabs = {
  overview: OverviewTab,
  integrity: IntegrityTab,
  largest: LargestTab,
  automatic: AutomaticTab,
  steps: StepsTab,
  reports: ReportsTab,
};

/** Health of a repository: one button for most people, then each tool of git. */
export default function MaintenanceView({ repoId, params }: ViewProps) {
  const { t } = useTranslation("maintenance");
  const [tab, setTab] = useViewPreference("maintenance.tab", "overview");
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when navigate() asks for a tab
  useEffect(() => {
    if (typeof params.tab === "string" && params.tab in tabs) setTab(params.tab);
  }, [params]);
  return (
    <Tabs
      label={t("tabs.label")}
      value={tab}
      onValueChange={setTab}
      className="min-h-0 flex-1"
      items={Object.entries(tabs).map(([value, Content]) => ({
        value,
        label: t(`tabs.${value}`),
        content: <Content key={repoId} repoId={repoId} />,
      }))}
    />
  );
}
