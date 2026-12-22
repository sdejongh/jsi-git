import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useSettings } from "@/stores/settings";
import { IconButton } from "../Button";
import { ActionButton } from "./DiffRows";
import type { DiffAction } from "./types";

/**
 * The actions on the selected lines. Guided keeps it in place while nothing is selected, to say how to do it;
 * the other modes give the space back to the code.
 */
export function SelectionBar({
  count,
  actions,
  busy,
  onAction,
  onClear,
}: {
  count: number;
  actions: readonly DiffAction[];
  busy: boolean;
  onAction: (action: DiffAction) => void;
  onClear: () => void;
}) {
  const { t } = useTranslation("diff");
  const guided = useSettings((state) => state.mode === "guided");
  if (count === 0 && !guided) return null;
  return (
    <div className="flex min-h-panel-head shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-line border-t bg-raised px-pad py-1.5 text-sm compact:py-0.5">
      {count === 0 ? (
        <p className="text-pretty text-muted">{t("selectionHelp")}</p>
      ) : (
        <>
          <span className="font-medium">{t("selected", { count })}</span>
          <span className="ml-auto flex items-center gap-1.5">
            {actions.map((action) => (
              <ActionButton
                key={action.kind}
                kind={action.kind}
                label={t(`action.${action.kind}Lines`, { count })}
                short={t(`action.${action.kind}`)}
                prominent
                disabled={busy}
                onClick={() => onAction(action)}
              />
            ))}
            <IconButton icon={X} size="sm" label={t("clearSelection")} shortcut="escape" onClick={onClear} />
          </span>
        </>
      )}
    </div>
  );
}
