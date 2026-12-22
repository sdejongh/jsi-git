import { useTranslation } from "react-i18next";
import { Dialog, useDialogHandle } from "@/components";
import type { RepoId } from "@/ipc/types";
import { CompareView } from "./CompareView";

export function CompareDialog({ repoId, from, to }: { repoId: RepoId; from: string; to: string }) {
  const { t } = useTranslation("history");
  const { open, close } = useDialogHandle();
  return (
    <Dialog open={open} onOpenChange={() => close()} title={t("compare.title")} size="xl" flush>
      <div className="flex h-[70vh] flex-col">
        <CompareView repoId={repoId} from={from} to={to} onNavigate={() => close()} />
      </div>
    </Dialog>
  );
}
