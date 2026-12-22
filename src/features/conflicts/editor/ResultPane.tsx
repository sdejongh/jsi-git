import { EditorView } from "@codemirror/view";
import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useSettings } from "@/stores/settings";
import { displayPath } from "../model/paths";
import type { ChoiceType } from "../model/regions";
import type { SideNames } from "../names";
import { saveSession } from "./finish";
import { barHeight, type PaneLayout, type ResultLabels, resultExtensions, setLayout } from "./panes";
import type { ConflictSession } from "./session";

/** Where the lines of the result come from, for the bar above each conflict. */
export function useStatusText(names: SideNames): (type: ChoiceType) => string {
  const { t } = useTranslation("conflicts");
  return useMemo(() => {
    const values = { ours: names.ours.short, theirs: names.theirs.short };
    return (type) => t(`status.${type}`, values);
  }, [t, names]);
}

export interface ResultPaneProps {
  session: ConflictSession;
  names: SideNames;
  layout: PaneLayout;
  /** Gives the editor to the parent, to scroll it with others. */
  onView?: (view: EditorView | null) => void;
}

/** The editor of the result. Its content lives in the session, so it can come and go. */
export function ResultPane({ session, names, layout, onView }: ResultPaneProps) {
  const { t } = useTranslation("conflicts");
  const mode = useSettings((state) => state.mode);
  const status = useStatusText(names);
  const host = useRef<HTMLDivElement>(null);
  const labels = useMemo(
    (): ResultLabels => ({
      aria: t("result.label", { file: displayPath(session.path) }),
      status,
      empty: (type) => t(type === "unresolved" ? "result.choose" : "result.empty"),
    }),
    [t, status, session.path],
  );

  useEffect(() => {
    if (!host.current) return;
    session.setAppearance(
      resultExtensions({
        labels,
        barHeight: barHeight[mode],
        editor: {
          choose: (choice) => session.choose(choice),
          move: (step) => session.move(step),
          finish: () => void saveSession(session),
        },
        onActivate: (index) => session.activate(index),
      }),
    );
    const view = new EditorView({
      parent: host.current,
      state: session.state,
      dispatchTransactions: (transactions) => session.apply(transactions),
    });
    session.view = view;
    onView?.(view);
    session.reveal();
    return () => {
      session.view = null;
      onView?.(null);
      view.destroy();
    };
  }, [session, labels, mode, onView]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new editor needs its layout too
  useEffect(() => {
    session.view?.dispatch({ effects: setLayout.of(layout) });
  }, [session, layout, labels, mode]);

  return <div ref={host} className="h-full min-h-0" />;
}
