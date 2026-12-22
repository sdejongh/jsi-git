import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Tabs } from "@/components";
import type { ViewProps } from "@/extensions";
import { useRepository } from "@/ipc/repo";
import { useViewPreference } from "@/stores/settings";
import { IndexTab } from "./IndexTab";
import { ObjectsTab } from "./ObjectsTab";
import { RefsTab } from "./RefsTab";
import { ReplacementsTab } from "./ReplacementsTab";
import { StorageTab } from "./StorageTab";

const tabs = {
  objects: ObjectsTab,
  refs: RefsTab,
  index: IndexTab,
  replacements: ReplacementsTab,
  storage: StorageTab,
};

/** What a repository is made of, for the curious and for repairs. */
export default function InternalsView({ repoId, params }: ViewProps) {
  const { t } = useTranslation("internals");
  const isBare = useRepository(repoId)?.bare;
  const [tab, setTab] = useViewPreference("internals.tab", "objects");
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when navigate() asks for a tab
  useEffect(() => {
    if (typeof params.tab === "string" && params.tab in tabs) setTab(params.tab);
  }, [params]);
  return (
    <Tabs
      label={t("title")}
      value={tab}
      onValueChange={setTab}
      className="min-h-0 flex-1"
      items={Object.entries(tabs)
        .filter(([value]) => value !== "index" || !isBare)
        .map(([value, Content]) => ({
          value,
          label: t(`tabs.${value}`),
          content: <Content key={repoId} repoId={repoId} />,
        }))}
    />
  );
}
