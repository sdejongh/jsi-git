import { useTranslation } from "react-i18next";
import { Tabs } from "@/components";
import type { ViewProps } from "@/extensions";
import { useViewPreference } from "@/stores/settings";
import { CvsTab } from "./CvsTab";
import { PerforceTab } from "./PerforceTab";
import { ShareTab } from "./ShareTab";
import { SubversionTab } from "./SubversionTab";
import { TransferTab } from "./TransferTab";

const tabs = {
  transfer: TransferTab,
  svn: SubversionTab,
  p4: PerforceTab,
  cvs: CvsTab,
  share: ShareTab,
};

/** Exchanges with other systems, and direct sharing. */
export default function InteropView({ repoId }: ViewProps) {
  const { t } = useTranslation("interop");
  const [tab, setTab] = useViewPreference("interop.tab", "transfer");
  return (
    <Tabs
      label={t("title")}
      value={tab}
      onValueChange={setTab}
      className="min-h-0 flex-1"
      items={Object.entries(tabs).map(([value, Content]) => ({
        value,
        label: t(`tabs.${value}`),
        content: (
          <div className="mx-auto flex w-full max-w-[820px] flex-col gap-3 p-pad compact:gap-2">
            <Content key={repoId} repoId={repoId} />
          </div>
        ),
      }))}
    />
  );
}
