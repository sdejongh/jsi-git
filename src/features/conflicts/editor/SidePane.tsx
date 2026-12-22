import { EditorView } from "@codemirror/view";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useSettings } from "@/stores/settings";
import type { Side } from "../model/sides";
import type { SideNames } from "../names";
import { barHeight, createSideState, includesSide, type PaneLayout, setKept, setLayout } from "./panes";
import type { ConflictSession, SessionView } from "./session";

export interface SidePaneProps {
  session: ConflictSession;
  snapshot: SessionView;
  side: Side;
  names: SideNames;
  layout: PaneLayout;
  onView: (view: EditorView | null) => void;
}

/** One version of the file, read-only, with a button on each conflict to keep it. */
export function SidePane({ session, snapshot, side, names, layout, onView }: SidePaneProps) {
  const { t } = useTranslation("conflicts");
  const mode = useSettings((state) => state.mode);
  const host = useRef<HTMLDivElement>(null);
  const pane = useRef<EditorView | null>(null);
  const name = names[side].short;

  useEffect(() => {
    if (!host.current) return;
    const view = new EditorView({
      parent: host.current,
      state: createSideState(session.pieces, side, {
        labels: {
          aria: t("side.label", { name }),
          title: "",
          keep: t("side.keep"),
          kept: t("side.kept"),
          keepLabel: (index) => t("side.keepLabel", { name, number: index + 1 }),
          empty: t("side.empty"),
        },
        barHeight: barHeight[mode],
        onKeep: (index) => {
          // The button of a version that is alone in the result takes it back.
          if (session.snapshot().tracked[index]?.type === side) {
            session.activate(index);
            session.reset();
          } else session.choose(side, index);
        },
        onActivate: (index) => session.activate(index),
      }),
    });
    pane.current = view;
    onView(view);
    return () => {
      pane.current = null;
      onView(null);
      view.destroy();
    };
  }, [session, side, name, mode, t, onView]);

  const { tracked } = snapshot;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new pane needs its layout too
  useEffect(() => {
    pane.current?.dispatch({
      effects: [setLayout.of(layout), setKept(tracked.map((item) => includesSide(item.type, side)))],
    });
  }, [layout, tracked, side, session, name, mode, t]);

  return <div ref={host} className="h-full min-h-0" />;
}
