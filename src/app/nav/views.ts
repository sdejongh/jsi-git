import { Puzzle } from "lucide-react";
import { useMemo } from "react";
import type { IconType } from "@/components/types";
import { isFeatureShown } from "@/extensions/frozen";
import { getRegistry } from "@/extensions/registry";
import type { ListDetailView, RepoContext, ViewContribution } from "@/extensions/types";
import type { I18nKey } from "@/i18n";
import { usesMock } from "@/ipc/client";
import type { Repository } from "@/ipc/types";
import { type Mode, useSettings } from "@/stores/settings";
import { useViewTitles } from "@/stores/viewTitles";
import { useWorkspace } from "@/stores/workspace";
import { coreViews } from "./coreViews";

/** A view ready to be shown: what a feature declared, completed by the reserved view of the same id. */
export interface NavView {
  id: string;
  title: I18nKey;
  description: I18nKey | null;
  icon: IconType;
  nav: "main" | "tools" | "hidden";
  order: number;
  shortcut?: string;
  /** Null for a reserved view that no feature provides yet. */
  view: ViewContribution | null;
}

/** In Compact these two share the screen: choosing either shows both, with the detail in a third pane. */
export const workbench = ["changes", "history"] as const;

const startViews: Record<Mode, string> = { guided: "changes", compact: "changes", visual: "history" };

export function allViews(): NavView[] {
  const provided = new Map(getRegistry().views.map((view) => [view.id, view]));
  const reserved = coreViews.map<NavView>((core) => {
    const view = provided.get(core.id) ?? null;
    provided.delete(core.id);
    return {
      id: core.id,
      title: view?.title ?? `nav:${core.id}.title`,
      description: view?.description ?? `nav:${core.id}.description`,
      icon: view?.icon ?? core.icon,
      nav: view?.nav ?? core.nav,
      order: view?.order ?? core.order,
      shortcut: view?.shortcut ?? core.shortcut,
      view,
    };
  });
  const extra = [...provided.values()].map<NavView>((view) => ({
    id: view.id,
    title: view.title ?? `${view.id}:title`,
    description: view.description ?? null,
    icon: view.icon ?? Puzzle,
    nav: view.nav ?? "tools",
    order: view.order ?? 100,
    shortcut: view.shortcut,
    view,
  }));
  return (
    [...reserved, ...extra]
      // The placeholder of a hidden tool would bring it back. Its view id is its feature id.
      .filter(({ id, view }) => view !== null || (usesMock && isFeatureShown(id)))
      .sort((a, b) => a.order - b.order)
  );
}

/** The view to show: the one last chosen if it still exists, else the start view of the mode. */
export function resolveViewId(chosen: string | null, mode: Mode): string {
  const views = allViews();
  if (chosen !== null && views.some((view) => view.id === chosen)) return chosen;
  const start = startViews[mode];
  return views.some((view) => view.id === start) ? start : (views[0]?.id ?? start);
}

export function useNavigation(repo: Repository) {
  const mode = useSettings((state) => state.mode);
  const chosen = useWorkspace((state) => state.repos[repo.id]?.viewId ?? null);
  const titles = useViewTitles();
  return useMemo(() => {
    const currentId = resolveViewId(chosen, mode);
    const ctx: RepoContext = { repo, mode, viewId: currentId };
    const views = allViews()
      .filter(({ view }) => view?.when?.(ctx) ?? true)
      .map((view) => ({ ...view, title: titles[`${repo.id}/${view.id}`] ?? view.title }));
    return {
      views,
      main: views.filter((view) => view.nav === "main"),
      tools: views.filter((view) => view.nav === "tools"),
      current: views.find((view) => view.id === currentId) ?? views[0],
    };
  }, [repo, chosen, mode, titles]);
}

export function isListDetail(view: ViewContribution): view is ListDetailView {
  return "list" in view;
}
