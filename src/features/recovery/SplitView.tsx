import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Pane, PaneGroup, PaneSeparator } from "@/components";

/** A list and what it shows, in a tab. */
export function SplitView({ id, list, children }: { id: string; list: ReactNode; children: ReactNode }) {
  const { t } = useTranslation("recovery");
  return (
    <PaneGroup id={id}>
      <Pane id="list" defaultSize="42%" minSize={280}>
        {list}
      </Pane>
      <PaneSeparator label={t("resize")} />
      <Pane id="detail" minSize={300} className="bg-surface">
        {children}
      </Pane>
    </PaneGroup>
  );
}
