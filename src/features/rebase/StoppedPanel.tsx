import { useTranslation } from "react-i18next";
import type { RebaseState } from "@/bindings/RebaseState";
import { Button } from "@/components";
import { navigate } from "@/extensions";
import type { Repository } from "@/ipc/types";

/** What can be done with the commit where the rebase stopped, before going on. */
export function StoppedPanel({ repo, state }: { repo: Repository; state: RebaseState }) {
  const { t } = useTranslation("rebase");
  if (state.reason !== "edit" && state.reason !== "break") return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <Button size="sm" onClick={() => navigate("changes", {}, repo.id)}>
        {t("stopped.showChanges", { count: repo.changes })}
      </Button>
      <span className="text-muted text-sm">{t("stopped.goOn")}</span>
    </div>
  );
}
