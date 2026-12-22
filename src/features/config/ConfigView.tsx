import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Segmented, Tabs } from "@/components";
import type { ViewProps } from "@/extensions";
import { useRepository } from "@/ipc/repo";
import type { Repository } from "@/ipc/types";
import { useViewPreference } from "@/stores/settings";
import { AliasesTab } from "./AliasesTab";
import { AllTab } from "./AllTab";
import { AttributesTab } from "./AttributesTab";
import { EverydayForm } from "./EverydayForm";
import type { UserScope } from "./everyday";
import { MailmapTab } from "./MailmapTab";
import { ProfilesTab } from "./ProfilesTab";

const tabs = ["everyday", "profiles", "aliases", "attributes", "mailmap", "all"];

/** How git behaves, from the plain questions to the raw files. */
export default function ConfigView({ repoId, params }: ViewProps) {
  const { t } = useTranslation("config");
  const repo = useRepository(repoId);
  const [tab, setTab] = useViewPreference("config.tab", "everyday");
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when navigate() asks for a tab
  useEffect(() => {
    if (typeof params.tab === "string" && tabs.includes(params.tab)) setTab(params.tab);
  }, [params]);
  if (!repo) return null;
  return (
    <Tabs
      label={t("tabs.label")}
      value={tab}
      onValueChange={setTab}
      className="min-h-0 flex-1"
      items={[
        { value: "everyday", label: t("tabs.everyday"), content: <EverydayTab key={repoId} repo={repo} /> },
        { value: "profiles", label: t("tabs.profiles"), content: <ProfilesTab key={repoId} repo={repo} /> },
        { value: "aliases", label: t("tabs.aliases"), content: <AliasesTab key={repoId} repoId={repoId} /> },
        ...(repo.bare
          ? []
          : [
              {
                value: "attributes",
                label: t("tabs.attributes"),
                content: <AttributesTab key={repoId} repoId={repoId} />,
              },
              {
                value: "mailmap",
                label: t("tabs.mailmap"),
                content: <MailmapTab key={repoId} repoId={repoId} />,
              },
            ]),
        { value: "all", label: t("tabs.all"), content: <AllTab key={repoId} repoId={repoId} /> },
      ]}
    />
  );
}

function EverydayTab({ repo }: { repo: Repository }) {
  const { t } = useTranslation("config");
  const [scope, setScope] = useState<UserScope>("local");
  return (
    <div className="mx-auto w-full max-w-[820px] p-pad">
      <div className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 compact:mb-4">
        <Segmented<UserScope>
          label={t("scope.label")}
          value={scope}
          onValueChange={setScope}
          options={[
            { value: "local", label: t("scope.localNamed", { name: repo.name }) },
            { value: "global", label: t("scope.global") },
          ]}
        />
        <p className="min-w-0 flex-1 basis-64 text-pretty text-muted text-sm">{t(`scope.${scope}Help`)}</p>
      </div>
      <EverydayForm key={scope} repoId={repo.id} scope={scope} />
    </div>
  );
}
