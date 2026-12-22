import { useTranslation } from "react-i18next";
import { Button } from "@/components/Button";
import { Progress } from "@/components/Feedback";
import { cancelOperation } from "@/ipc/operation";
import { useRunningOperation } from "@/stores/operations";
import { phaseLabel } from "./phase";

/**
 * What runs outside of any repository, such as a clone. It has no tab nor header to show it, and a clone can
 * be started from the welcome screen, where there is nothing else.
 */
export function RunningCard() {
  const { t } = useTranslation("components");
  const operation = useRunningOperation(null);
  if (!operation) return null;
  const details = [phaseLabel(operation), operation.throughput].filter(Boolean).join(" · ");
  return (
    <section
      key={operation.opId}
      aria-label={operation.title}
      // Appears late, so that what is done at once does not flash.
      className="fixed bottom-4 left-1/2 z-40 flex w-[min(26rem,calc(100vw-2rem))] -translate-x-1/2 animate-[fade-in_180ms_ease-out_500ms_both] items-center gap-3 rounded-panel border border-line bg-raised p-3.5 shadow-raised"
    >
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{operation.title}</p>
        <Progress className="mt-2" value={operation.percent} label={operation.title} />
        <p className="tabular mt-1.5 truncate text-muted text-sm">{details || "\u00a0"}</p>
      </div>
      <Button size="sm" onClick={() => void cancelOperation(operation.opId)}>
        {t("cancel")}
      </Button>
    </section>
  );
}
