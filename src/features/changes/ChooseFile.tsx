import { MousePointerClick } from "lucide-react";
import { useTranslation } from "react-i18next";
import { EmptyState } from "@/components";
import type { ViewProps } from "@/extensions";
import { useStatus } from "@/ipc/status";
import { CleanState } from "./CleanState";

/** Invites to pick a file, or says what to do next when there is none to pick. */
export function ChooseFile({ repoId }: ViewProps) {
  const { t } = useTranslation("changes");
  const { data } = useStatus(repoId);
  if (!data) return null;
  if (data.files.length === 0) return <CleanState repoId={repoId} />;
  return <EmptyState icon={MousePointerClick} title={t("choose")} guidance={t("chooseGuidance")} />;
}
