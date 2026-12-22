import { GitBranchPlus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components";
import type { Slots } from "@/extensions";
import { openCreate } from "./actions";

/** In the details of a commit, where people look for it. */
export default function CreateAtCommit({ repoId, commit }: Slots["history.commit"]) {
  const { t } = useTranslation("branches");
  return (
    <Button size="sm" icon={GitBranchPlus} onClick={() => void openCreate(repoId, commit.sha)}>
      {t("menu.createAt")}
    </Button>
  );
}
