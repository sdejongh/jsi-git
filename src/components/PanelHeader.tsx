import { X } from "lucide-react";
import { createContext, type ReactNode, useContext } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "./Button";
import { cn } from "./cn";

/** Provided by the shell when a panel can be closed, as the detail drawer of Visual mode. */
export const PanelCloseContext = createContext<(() => void) | null>(null);

export interface PanelHeaderProps {
  title: ReactNode;
  /** Next to the title: a count, a badge. */
  meta?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

/** The title bar of a list or detail panel. It adds the close button when the layout needs one. */
export function PanelHeader({ title, meta, actions, className }: PanelHeaderProps) {
  const { t } = useTranslation("components");
  const onClose = useContext(PanelCloseContext);
  return (
    <header
      className={cn("flex h-panel-head shrink-0 items-center gap-2 border-line border-b px-pad", className)}
    >
      <h2 className="min-w-0 truncate font-semibold">{title}</h2>
      {meta}
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {actions}
        {onClose && <IconButton icon={X} size="sm" label={t("closePanel")} onClick={onClose} />}
      </div>
    </header>
  );
}
