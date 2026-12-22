import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Tabs } from "@/components";
import type { ViewProps } from "@/extensions";
import { useRepository } from "@/ipc/repo";
import { useViewPreference } from "@/stores/settings";
import { LostTab } from "./LostTab";
import { PointsTab } from "./PointsTab";
import { ReflogTab } from "./ReflogTab";

const tabs = ["reflog", "points", "lost"];

/** Three ways to find something again, from the most usual to the slowest. */
export default function RecoveryView({ repoId, params }: ViewProps) {
  const { t } = useTranslation("recovery");
  const repo = useRepository(repoId);
  const [tab, setTab] = useViewPreference("recovery.tab", "reflog");
  const reference = typeof params.reference === "string" ? params.reference : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when navigate() asks for a tab
  useEffect(() => {
    const asked = reference ? "reflog" : params.tab;
    if (typeof asked === "string" && tabs.includes(asked)) setTab(asked);
  }, [params]);
  if (!repo) return null;
  return (
    <Tabs
      label={t("tabs.label")}
      value={tab}
      onValueChange={setTab}
      className="min-h-0 flex-1"
      items={[
        {
          value: "reflog",
          label: t("tabs.reflog"),
          content: <ReflogTab key={`${repoId}:${reference}`} repo={repo} initial={reference} />,
        },
        { value: "points", label: t("tabs.points"), content: <PointsTab key={repoId} repo={repo} /> },
        { value: "lost", label: t("tabs.lost"), content: <LostTab key={repoId} repo={repo} /> },
      ]}
    />
  );
}
