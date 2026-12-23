import { useTranslation } from "react-i18next";
import { Banner, Button } from "@/components";
import { hasCommand, navigate } from "@/extensions";
import { useRepositoryInfo } from "@/ipc/repo";
import type { Repository } from "@/ipc/types";
import { useSettings } from "@/stores/settings";

/** Tells that older history is absent, because it explains otherwise puzzling results. */
export function ShallowBanner({ repo }: { repo: Repository }) {
  const { t } = useTranslation("repo-info");
  const { data } = useRepositoryInfo(repo.id);
  const tip = `shallow.${repo.id}`;
  const dismissed = useSettings((state) => state.dismissedTips.includes(tip));
  const dismissTip = useSettings((state) => state.dismissTip);
  if (!data?.isShallow || dismissed) return null;
  // The tool that completes the history may be hidden: the options of fetch can do it too.
  const hasSparse = hasCommand("sparse.open");
  return (
    <Banner
      title={t("shallow.title")}
      onDismiss={() => dismissTip(tip)}
      className="border-line border-b"
      actions={
        hasSparse && (
          <Button size="sm" onClick={() => navigate("sparse", { tab: "missing" }, repo.id)}>
            {t("shallow.complete")}
          </Button>
        )
      }
    >
      {t(hasSparse ? "shallow.help" : "shallow.helpFetch")}
    </Banner>
  );
}
