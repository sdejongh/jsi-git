import { useTranslation } from "react-i18next";
import { Banner, Explain } from "@/components";
import { useAppInfo } from "@/ipc/app";
import { EverydayForm } from "./EverydayForm";

/** The settings of git for this user, whichever repository is open, and even before there is one. */
export default function GlobalPanel() {
  const { t } = useTranslation("config");
  const git = useAppInfo().data?.git;
  if (git?.type === "unusable") return <Banner tone="warning" title={t("panel.noGit")} />;
  return (
    <>
      <Explain className="mb-5">{t("panel.help")}</Explain>
      <EverydayForm repoId={null} scope="global" />
    </>
  );
}
