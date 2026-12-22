import { ChevronRight } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSettings } from "@/stores/settings";
import { cn } from "./cn";

export interface DisclosureProps {
  /** Defaults to "More options". */
  title?: string;
  /** Defaults to open, except in Guided, where rare options stay folded away. */
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}

/** Options that few people need, one click away. */
export function Disclosure({ title, defaultOpen, className, children }: DisclosureProps) {
  const { t } = useTranslation("components");
  const mode = useSettings((state) => state.mode);
  const [open, setOpen] = useState(defaultOpen ?? mode !== "guided");
  const id = useId();
  return (
    <section className={cn("border-line border-t pt-2", className)}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="-ml-1 flex h-control-sm items-center gap-1.5 rounded-control px-1 font-medium text-muted text-sm hover:text-fg"
      >
        <ChevronRight className={cn("size-3.5 transition-transform", open && "rotate-90")} aria-hidden />
        {title ?? t("moreOptions")}
      </button>
      {open && (
        <div id={id} className="flex flex-col gap-4 pt-2 compact:gap-3">
          {children}
        </div>
      )}
    </section>
  );
}
