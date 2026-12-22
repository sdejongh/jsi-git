import { Lightbulb, X } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useSettings } from "@/stores/settings";
import { cn } from "./cn";

export interface ExplainProps {
  children: ReactNode;
  /** Lets the user close it for good. Use a stable id, such as "changes.staging". */
  tipId?: string;
  className?: string;
}

/**
 * One or two sentences in plain words, visible in Guided mode only. With `tipId` it is a first-use tip;
 * without, it stays as the permanent caption of a control. Never put here what every mode must know.
 */
export function Explain({ children, tipId, className }: ExplainProps) {
  const { t } = useTranslation("components");
  const visible = useSettings((s) => s.mode === "guided" && !(tipId && s.dismissedTips.includes(tipId)));
  const dismissTip = useSettings((s) => s.dismissTip);
  if (!visible) return null;
  if (!tipId) return <p className={cn("text-pretty text-muted text-sm", className)}>{children}</p>;
  return (
    <div
      className={cn(
        "flex items-start gap-2.5 rounded-control bg-accent-soft py-2 pr-2 pl-3 text-fg text-sm",
        className,
      )}
    >
      <Lightbulb className="mt-px size-4 shrink-0 text-accent-text" aria-hidden />
      <p className="min-w-0 flex-1 text-pretty">{children}</p>
      <button
        type="button"
        aria-label={t("dismissTip")}
        title={t("dismissTip")}
        onClick={() => dismissTip(tipId)}
        className="rounded p-0.5 text-muted hover:text-fg"
      >
        <X className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}
