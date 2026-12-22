import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Tabs } from "@/components";
import type { ViewProps } from "@/extensions";
import { CreateTab } from "./CreateTab";
import { ReadTab } from "./ReadTab";

/** History in a file, to carry it without a server. */
export default function BundlesView({ repoId }: ViewProps) {
  const { t } = useTranslation("bundles");
  const [tab, setTab] = useState("create");
  return (
    <Tabs
      label={t("tabs.label")}
      value={tab}
      onValueChange={setTab}
      className="min-h-0 flex-1 bg-surface"
      items={[
        { value: "create", label: t("tabs.create"), content: <CreateTab key={repoId} repoId={repoId} /> },
        { value: "read", label: t("tabs.read"), content: <ReadTab key={repoId} repoId={repoId} /> },
      ]}
    />
  );
}
