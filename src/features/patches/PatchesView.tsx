import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Tabs } from "@/components";
import type { ViewProps } from "@/extensions";
import { useRepository } from "@/ipc/repo";
import { ApplyTab } from "./ApplyTab";
import { type ExportSeries, ExportTab } from "./ExportTab";
import { RequestTab } from "./RequestTab";
import { SendTab } from "./SendTab";

/** Exchanging commits without a server in common. */
export default function PatchesView({ repoId, params }: ViewProps) {
  const { t } = useTranslation("patches");
  const repo = useRepository(repoId);
  const asked = typeof params.tab === "string" ? params.tab : "apply";
  const [tab, setTab] = useState(asked);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when navigate() asks for a tab
  useEffect(() => setTab(asked), [params]);
  if (!repo) return null;
  const series = (params.series as ExportSeries | undefined) ?? null;
  return (
    <Tabs
      label={t("tabs.label")}
      value={tab}
      onValueChange={setTab}
      className="min-h-0 flex-1"
      items={[
        { value: "apply", label: t("tabs.apply"), content: <ApplyTab key={repoId} repo={repo} /> },
        {
          value: "export",
          label: t("tabs.export"),
          content: (
            <ExportTab key={`${repoId}:${series?.revision}:${series?.count}`} repo={repo} series={series} />
          ),
        },
        { value: "request", label: t("tabs.request"), content: <RequestTab key={repoId} repo={repo} /> },
        { value: "send", label: t("tabs.send"), content: <SendTab key={repoId} repo={repo} /> },
      ]}
    />
  );
}
