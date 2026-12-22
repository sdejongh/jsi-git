import { MousePointerClick } from "lucide-react";
import { type ComponentType, Suspense, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/components/cn";
import { EmptyState, SkeletonRows } from "@/components/Feedback";
import { PanelCloseContext } from "@/components/PanelHeader";
import { Pane, PaneGroup, PaneSeparator } from "@/components/Panes";
import { ErrorBoundary } from "@/extensions/ErrorBoundary";
import type { ListDetailView, ViewProps } from "@/extensions/types";
import type { RepoSummary } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { useViewSelection, useWorkspace, type ViewParams } from "@/stores/workspace";
import { isListDetail, type NavView, useNavigation, workbench } from "./views";

const noParams: ViewParams = {};

/** Shows the current view of a repository, arranged for the current mode. */
export function ViewHost({ repo }: { repo: RepoSummary }) {
  const mode = useSettings((state) => state.mode);
  const params = useWorkspace((state) => state.repos[repo.id]?.params ?? noParams);
  const { current, views } = useNavigation(repo);
  if (!current) return null;
  const props: ViewProps = { repoId: repo.id, viewId: current.id, params };

  if (mode === "compact" && (workbench as readonly string[]).includes(current.id)) {
    const pair = workbench.map((id) => views.find((view) => view.id === id));
    if (pair.every((view) => view?.view && isListDetail(view.view))) {
      return <Workbench key={repo.id} views={pair as NavView[]} currentId={current.id} {...props} />;
    }
  }
  if (!current.view) return <Placeholder view={current} />;
  if (!isListDetail(current.view)) {
    return <Slot key={`${repo.id}/${current.id}`} component={current.view.component} {...props} />;
  }
  const Arrangement = mode === "visual" ? CanvasWithDrawer : SideBySide;
  return <Arrangement key={`${repo.id}/${current.id}`} view={current.view} {...props} />;
}

function Slot({ component: Component, ...props }: ViewProps & { component: ComponentType<ViewProps> }) {
  return (
    <ErrorBoundary>
      <Suspense fallback={<SkeletonRows />}>
        <Component {...props} />
      </Suspense>
    </ErrorBoundary>
  );
}

function Detail({ view, ...props }: ViewProps & { view: ListDetailView }) {
  const { t } = useTranslation("shell");
  const [selected] = useViewSelection(props.repoId, props.viewId);
  if (selected.length > 0) return <Slot component={view.detail} {...props} />;
  if (view.emptyDetail) return <Slot component={view.emptyDetail} {...props} />;
  return (
    <EmptyState icon={MousePointerClick} title={t("nothingSelected")} guidance={t("nothingSelectedHelp")} />
  );
}

/** Guided, and Compact outside the workbench. */
function SideBySide({ view, ...props }: ViewProps & { view: ListDetailView }) {
  const { t } = useTranslation("shell");
  const mode = useSettings((state) => state.mode);
  return (
    <PaneGroup id={`${mode}.${view.id}`} className="min-h-0 flex-1">
      {/* A commit list has columns: it takes half. */}
      <Pane id="list" defaultSize={view.id === "history" ? "50%" : "38%"} minSize={240} maxSize="70%">
        <Slot component={view.list} {...props} />
      </Pane>
      <PaneSeparator label={t("resize")} />
      <Pane id="detail" minSize={280} className="bg-surface">
        <Detail view={view} {...props} />
      </Pane>
    </PaneGroup>
  );
}

/** Compact start view: two lists, and the detail of the one last used. */
function Workbench({
  views,
  currentId,
  repoId,
  params,
}: ViewProps & { views: NavView[]; currentId: string }) {
  const { t } = useTranslation("shell");
  const setView = useWorkspace((state) => state.setView);
  const current = views.find((view) => view.id === currentId)?.view as ListDetailView;
  return (
    <PaneGroup id="compact.workbench" className="min-h-0 flex-1">
      {views.flatMap(({ id, view }, i) => [
        <Pane key={id} id={id} defaultSize={i === 0 ? "21%" : "47%"} minSize={180}>
          <div
            className={cn("flex min-h-0 flex-1 flex-col", id !== currentId && "opacity-90")}
            onFocusCapture={() => id !== currentId && setView(repoId, id)}
            onPointerDownCapture={() => id !== currentId && setView(repoId, id)}
          >
            <Slot
              component={(view as ListDetailView).list}
              repoId={repoId}
              viewId={id}
              params={id === currentId ? params : noParams}
            />
          </div>
        </Pane>,
        <PaneSeparator key={`${id}-separator`} label={t("resize")} />,
      ])}
      <Pane id="detail" minSize={220} className="bg-surface">
        <Detail key={currentId} view={current} repoId={repoId} viewId={currentId} params={params} />
      </Pane>
    </PaneGroup>
  );
}

/** Visual: the list or graph owns the space; the detail slides in from the right. */
function CanvasWithDrawer({ view, ...props }: ViewProps & { view: ListDetailView }) {
  const [selected, setSelection] = useViewSelection(props.repoId, props.viewId);
  const open = selected.length > 0;
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !document.querySelector("[role=dialog],[role=menu]")
      ) {
        useWorkspace.getState().setSelection(props.repoId, props.viewId, []);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, props.repoId, props.viewId]);
  return (
    <div className="@container relative flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <Slot component={view.list} {...props} />
      </div>
      {open && (
        // Beside the list as long as both fit, so that no part of the graph is hidden.
        <aside className="absolute inset-y-0 right-0 z-10 flex w-[min(420px,88%)] animate-[drawer-in_180ms_ease-out] flex-col border-line border-l bg-surface shadow-raised @min-[620px]:relative @min-[620px]:w-[clamp(280px,42cqw,440px)] @min-[620px]:shrink-0 @min-[620px]:shadow-none">
          <PanelCloseContext.Provider value={() => setSelection([])}>
            <Detail view={view} {...props} />
          </PanelCloseContext.Provider>
        </aside>
      )}
    </div>
  );
}

/** Browser preview only: marks the place of a view that no feature provides yet. */
function Placeholder({ view }: { view: NavView }) {
  const { t } = useTranslation();
  return (
    <EmptyState
      icon={view.icon}
      title={t(view.title)}
      description={view.description && t(view.description)}
      guidance={t("shell:placeholder")}
    />
  );
}
