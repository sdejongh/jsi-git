import type { DragEndEvent } from "@dnd-kit/core";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Explain } from "@/components/Explain";
import { Pane, PaneGroup, PaneSeparator } from "@/components/Panes";
import { guard } from "@/extensions/actions";
import { DragDropProvider } from "@/extensions/dnd";
import { useAppInfo } from "@/ipc/app";
import { moveRepository, useRepositories } from "@/ipc/repo";
import type { RepoId, Repository } from "@/ipc/types";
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
import { GitProblem } from "./welcome/GitProblem";
import { Home, UnreadableRepository } from "./welcome/Home";
import { Welcome } from "./welcome/Welcome";

interface LayoutProps {
  /** Null when no tab is open. */
  repo: Repository | null;
}

/** The window: repositories, tabs, and the active repository laid out for the current mode. */
export function Shell() {
  const mode = useSettings((state) => state.mode);
  const onboarded = useSettings((state) => state.onboarded);
  const activeTab = useWorkspace((state) => state.activeTab);
  const repositories = useRepositories();
  const git = useAppInfo().data?.git;

  // Nothing works without git: this comes before the welcome.
  if (git?.type === "unusable") return <GitProblem error={git.error} />;
  if (!onboarded) return <Welcome hasRepositories={repositories.length > 0} />;
  const repo = repositories.find((item) => item.id === activeTab) ?? null;
  const Layout = layouts[mode];
  return (
    <DragDropProvider onReorder={reorder}>
      <Layout repo={repo} />
    </DragDropProvider>
  );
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
    void guard(from.repoId, () =>
      moveRepository(from.repoId, to.groupId, to.sort === "repo" ? to.repoId : null),
    );
  }
  return true;
}

/** Its folder is gone, git may not run in it yet, or cannot read it. */
const isUnreadable = (repo: Repository) =>
  repo.missing || !repo.trusted || (repo.error !== null && !repo.loaded);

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

function RepoContent({ repo }: { repo: Repository }) {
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
function ViewTip({ repo }: { repo: Repository }) {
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
        {repo && isUnreadable(repo) && <UnreadableRepository repo={repo} />}
        {repo && !isUnreadable(repo) && (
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
          {repo && !isUnreadable(repo) && <NavRail repo={repo} />}
        </div>
        <Sidebar />
        <div className="flex min-w-0 flex-1 flex-col">
          <TabStrip />
          {repo === null && <Home />}
          {repo && isUnreadable(repo) && <UnreadableRepository repo={repo} />}
          {repo && !isUnreadable(repo) && (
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
        {repo && isUnreadable(repo) && <UnreadableRepository repo={repo} />}
        {repo && !isUnreadable(repo) && (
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
