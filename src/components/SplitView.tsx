import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Pane, PaneGroup, PaneSeparator } from "./Panes";

export interface SplitViewProps {
  /** Remembers the sizes. */
  id: string;
  list: ReactNode;
  /** The detail. */
  children: ReactNode;
}

/** A list and what it shows, inside a tab. A whole view declares `list` and `detail` in its manifest instead. */
export function SplitView({ id, list, children }: SplitViewProps) {
  const { t } = useTranslation();
  return (
    <PaneGroup id={id}>
      <Pane id="list" defaultSize="42%" minSize={260}>
        {list}
      </Pane>
      <PaneSeparator label={t("shell:resize")} />
      <Pane id="detail" minSize={300} className="bg-surface">
        {children}
      </Pane>
    </PaneGroup>
  );
}
