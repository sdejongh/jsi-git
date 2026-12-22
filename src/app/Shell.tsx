import type { DragEndEvent } from "@dnd-kit/core";
import { type ReactNode, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Explain } from "@/components/Explain";
import { Pane, PaneGroup, PaneSeparator } from "@/components/Panes";
import { guard } from "@/extensions/actions";
import { DragDropProvider } from "@/extensions/dnd";
import { appKey, queryClient } from "@/ipc/queries";
import { closeRepository, moveRepository, openRepository, useRegistry } from "@/ipc/repo";
import type { RepoId, RepoSummary } from "@/ipc/types";
import { type Mode, useSettings } from "@/stores/settings";
import { useUi } from "@/stores/ui";
import { useWorkspace } from "@/stores/workspace";
import { ActivityPanel } from "./activity/ActivityPanel";
import { StatusBar } from "./activity/StatusBar";
import { Banners } from "./header/Banners";
import { CompactHeader, GuidedHeader, VisualHeader } from "./header/RepoHeader";
import { NavList, NavRail, NavTabs } from "./nav/NavItems";
import { RefTree } from "./nav/RefTree";
import { ViewHost } from "./nav/ViewHost";
import { useNavigation } from "./nav/views";
import { Sidebar } from "./sidebar/Sidebar";
import { TabStrip } from "./tabs/TabStrip";
import { Home, MissingRepository } from "./welcome/Home";
import { Welcome } from "./welcome/Welcome";

interface LayoutProps {
  /** Null when no tab is open. */
  repo: RepoSummary | null;
}

/** The window: repositories, tabs, and the active repository laid out for the current mode. */
export function Shell() {
  const mode = useSettings((state) => state.mode);
  const onboarded = useSettings((state) => state.onboarded);
  const activeTab = useWorkspace((state) => state.activeTab);
  const { data, isSuccess } = useRegistry();
  const prune = useWorkspace((state) => state.prune);
  useEffect(() => {
    if (isSuccess) prune(data.repos.map((repo) => repo.id));
  }, [isSuccess, data, prune]);
  useOpenRepositories();

  if (!onboarded) return <Welcome hasRepositories={data.repos.length > 0} />;
  const repo = data.repos.find((item) => item.id === activeTab) ?? null;
  const Layout = layouts[mode];
  return (
    <DragDropProvider onReorder={reorder}>
      <Layout repo={repo} />
    </DragDropProvider>
  );
}

/** Tells the backend which repositories to watch. */
function useOpenRepositories() {
  const tabs = useWorkspace((state) => state.tabs);
  const key = [...tabs].sort().join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the order of the tabs does not matter here
  useEffect(() => {
    const opened: RepoId[] = [...tabs];
    for (const id of opened) openRepository(id).catch(() => {});
    return () => {
      const { tabs: remaining } = useWorkspace.getState();
      for (const id of opened) if (!remaining.includes(id)) closeRepository(id).catch(() => {});
    };
  }, [key]);
}

interface SortData {
  sort: "tab" | "repo" | "group";
  repoId: RepoId;
  groupId: string | null;
}

function reorder({ active, over }: DragEndEvent): boolean {
  const from = active.data.current as SortData | undefined;
  const to = over?.data.current as SortData | undefined;
  if (!from?.sort) return false;
  if (!to?.sort || active.id === over?.id) return true;
  if (from.sort === "tab" && to.sort === "tab") useWorkspace.getState().moveTab(from.repoId, to.repoId);
  if (from.sort === "repo" && (to.sort === "repo" || to.sort === "group")) {
    void guard(from.repoId, async () => {
      await moveRepository(from.repoId, to.groupId, to.sort === "repo" ? to.repoId : null);
      await queryClient.invalidateQueries({ queryKey: appKey("registry") });
    });
  }
  return true;
}

/** The content with the activity panel under it. */
function WithActivity({ children }: { children: ReactNode }) {
  const { t } = useTranslation("shell");
  const open = useUi((state) => state.activityOpen);
  return (
    <PaneGroup id="activity" orientation="vertical" className="min-h-0 flex-1">
      <Pane id="content" minSize={160}>
        {children}
      </Pane>
      {open && (
        <>
          <PaneSeparator label={t("resize")} />
          <Pane id="activity" defaultSize={260} minSize={120} maxSize="70%">
            <ActivityPanel />
          </Pane>
        </>
      )}
    </PaneGroup>
  );
}

function RepoContent({ repo }: { repo: RepoSummary }) {
  return (
    <>
      <Banners repo={repo} />
      <ViewTip repo={repo} />
      <main className="flex min-h-0 flex-1 flex-col">
        <ViewHost repo={repo} />
      </main>
    </>
  );
}

/** What the view is for, in Guided mode and until dismissed. */
function ViewTip({ repo }: { repo: RepoSummary }) {
  const { t } = useTranslation();
  const { current } = useNavigation(repo);
  if (!current?.description) return null;
  return (
    <Explain tipId={`view.${current.id}`} className="mx-4 my-3 shrink-0">
      {t(current.description)}
    </Explain>
  );
}

/** One task at a time: labelled sidebar, a clear next action, tabs for the views. */
function GuidedLayout({ repo }: LayoutProps) {
  return (
    <div className="flex h-full">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TabStrip />
        {repo === null && <Home />}
        {repo?.missing && <MissingRepository repo={repo} />}
        {repo && !repo.missing && (
          <>
            <GuidedHeader repo={repo} />
            <NavTabs repo={repo} />
            <WithActivity>
              <RepoContent repo={repo} />
            </WithActivity>
          </>
        )}
      </div>
    </div>
  );
}

/** Everything on one screen: icon rail, narrow sidebar, three panes, status bar. */
function CompactLayout({ repo }: LayoutProps) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex min-h-0 flex-1">
        <div className="flex w-10 shrink-0 flex-col border-chrome-line border-r bg-chrome py-1.5">
          {repo && !repo.missing && <NavRail repo={repo} />}
        </div>
        <Sidebar />
        <div className="flex min-w-0 flex-1 flex-col">
          <TabStrip />
          {repo === null && <Home />}
          {repo?.missing && <MissingRepository repo={repo} />}
          {repo && !repo.missing && (
            <>
              <CompactHeader repo={repo} />
              <WithActivity>
                <RepoContent repo={repo} />
              </WithActivity>
            </>
          )}
        </div>
      </div>
      <StatusBar repo={repo} />
    </div>
  );
}

/** The graph in the middle of a dark frame: repositories as tiles, branches always in view. */
function VisualLayout({ repo }: LayoutProps) {
  return (
    <div className="flex h-full">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TabStrip />
        {repo === null && <Home />}
        {repo?.missing && <MissingRepository repo={repo} />}
        {repo && !repo.missing && (
          <>
            <VisualHeader repo={repo} />
            <div className="flex min-h-0 flex-1">
              <div className="flex w-[228px] shrink-0 flex-col gap-2 bg-chrome pt-2.5 text-chrome-fg max-[1100px]:w-[188px]">
                <NavList repo={repo} />
                <RefTree repo={repo} />
              </div>
              <div className="flex min-w-0 flex-1 flex-col bg-surface">
                <WithActivity>
                  <RepoContent repo={repo} />
                </WithActivity>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const layouts: Record<Mode, (props: LayoutProps) => ReactNode> = {
  guided: GuidedLayout,
  compact: CompactLayout,
  visual: VisualLayout,
};
