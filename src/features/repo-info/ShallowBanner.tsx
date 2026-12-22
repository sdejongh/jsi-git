import { useTranslation } from "react-i18next";
import { Banner } from "@/components";
import type { RepoSummary } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { useRepoDetails } from "./useRepoDetails";

/** Tells that older history is absent, because it explains otherwise puzzling results. */
export function ShallowBanner({ repo }: { repo: RepoSummary }) {
  const { t } = useTranslation("repo-info");
  const { data } = useRepoDetails(repo.id);
  const tip = `shallow.${repo.id}`;
  const dismissed = useSettings((state) => state.dismissedTips.includes(tip));
  const dismissTip = useSettings((state) => state.dismissTip);
  if (!data?.shallow || dismissed) return null;
  return (
    <Banner title={t("shallow.title")} onDismiss={() => dismissTip(tip)} className="border-line border-b">
      {t("shallow.help")}
    </Banner>
  );
}
