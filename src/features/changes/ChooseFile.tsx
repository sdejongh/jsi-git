import { MousePointerClick } from "lucide-react";
import { useTranslation } from "react-i18next";
import { EmptyState } from "@/components";
import type { ViewProps } from "@/extensions";
import { useRepository } from "@/ipc/repo";

/** Invites to pick a file, or stays blank when there is none to pick. */
export function ChooseFile({ repoId }: ViewProps) {
  const { t } = useTranslation("changes");
  const repo = useRepository(repoId);
  if (!repo?.changes) return null;
  return <EmptyState icon={MousePointerClick} title={t("choose")} guidance={t("chooseGuidance")} />;
}
