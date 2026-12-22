import { horizontalListSortingStrategy, SortableContext, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Plus, RotateCcw, TriangleAlert, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Avatar } from "@/components/Avatar";
import { IconButton } from "@/components/Button";
import { cn } from "@/components/cn";
import { TargetMenu } from "@/extensions/targets";
import { useRegistry } from "@/ipc/repo";
import type { RepoSummary } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { useUi } from "@/stores/ui";
import { useWorkspace } from "@/stores/workspace";

/** Open repositories. Drag to reorder, middle click to close; the shell restores them at startup. */
export function TabStrip() {
  const { t } = useTranslation("shell");
  const { data } = useRegistry();
  const tabs = useWorkspace((state) => state.tabs);
  const openPalette = useUi((state) => state.openPalette);
  const repos = tabs.flatMap((id) => data.repos.find((repo) => repo.id === id) ?? []);
  return (
    <div className="flex h-tabbar shrink-0 items-end border-chrome-line bg-chrome pr-2 pl-2 text-chrome-fg compact:items-stretch compact:border-b compact:pl-0 visual:items-center">
      <SortableContext items={tabs.map((id) => `tab:${id}`)} strategy={horizontalListSortingStrategy}>
        <div
          role="tablist"
          aria-label={t("tabs.title")}
          className="flex min-w-0 items-end overflow-x-auto scroll-hidden guided:gap-1 compact:items-stretch visual:items-center visual:gap-1"
        >
          {repos.map((repo) => (
            <RepoTab key={repo.id} repo={repo} />
          ))}
        </div>
      </SortableContext>
      <IconButton
        icon={Plus}
        size="sm"
        variant="chrome"
        label={t("tabs.open")}
        onClick={() => openPalette("")}
        className="ml-1 self-center"
      />
    </div>
  );
}

function RepoTab({ repo }: { repo: RepoSummary }) {
  const { t } = useTranslation("shell");
  const mode = useSettings((state) => state.mode);
  const { openTab, closeTab, reopenTab, tabs, closedTabs } = useWorkspace();
  const active = useWorkspace((state) => state.activeTab === repo.id);
  const element = useRef<HTMLDivElement | null>(null);
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({
    id: `tab:${repo.id}`,
    data: { sort: "tab", repoId: repo.id },
  });
  useEffect(() => {
    if (active) element.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active]);

  return (
    <TargetMenu
      type="repository"
      target={{ repo }}
      before={() => [
        {
          id: "close",
          label: t("tabs.close"),
          icon: X,
          shortcut: "mod+w",
          onSelect: () => closeTab(repo.id),
        },
        {
          id: "close-others",
          label: t("tabs.closeOthers"),
          disabled: tabs.length < 2,
          onSelect: () => {
            for (const id of tabs) if (id !== repo.id) closeTab(id);
            openTab(repo.id);
          },
        },
        {
          id: "reopen",
          label: t("tabs.reopen"),
          icon: RotateCcw,
          shortcut: "mod+shift+t",
          disabled: closedTabs.length === 0,
          onSelect: reopenTab,
        },
      ]}
    >
      <div
        ref={(node) => {
          element.current = node;
          setNodeRef(node);
        }}
        style={{ transform: CSS.Translate.toString(transform), transition }}
        onAuxClick={(event) => event.button === 1 && closeTab(repo.id)}
        className={cn(
          "group relative flex min-w-[92px] max-w-[220px] shrink items-center",
          "guided:h-[38px] guided:rounded-t-[10px] visual:h-[30px] visual:rounded-control compact:border-chrome-line compact:border-r",
          active
            ? "text-chrome-fg guided:bg-surface compact:bg-canvas visual:bg-chrome-active"
            : "text-chrome-muted hover:bg-chrome-hover hover:text-chrome-fg",
          isDragging && "z-10 opacity-70",
        )}
      >
        <button
          type="button"
          role="tab"
          aria-selected={active}
          title={repo.path}
          onClick={() => openTab(repo.id)}
          {...listeners}
          className="flex h-full min-w-0 flex-1 items-center gap-2 pl-3 focus-visible:-outline-offset-2 compact:gap-1.5 compact:pl-2.5"
        >
          {mode === "visual" && <Avatar name={repo.name} size={18} shape="square" />}
          {repo.conflicts > 0 && (
            <TriangleAlert
              className={cn("size-3.5 shrink-0", active && mode !== "visual" && "text-conflict")}
              aria-label={t("sidebar.conflicts", { count: repo.conflicts })}
            />
          )}
          <span className={cn("truncate", active && "font-medium")}>{repo.name}</span>
          {repo.changes > 0 && repo.conflicts === 0 && (
            <span
              role="img"
              className="size-1.5 shrink-0 rounded-full bg-current opacity-70"
              aria-label={t("sidebar.changes", { count: repo.changes })}
            />
          )}
        </button>
        <button
          type="button"
          tabIndex={-1}
          aria-label={t("tabs.closeName", { name: repo.name })}
          onClick={() => closeTab(repo.id)}
          className={cn(
            "mr-1.5 ml-1 rounded p-0.5 hover:bg-current/15",
            active ? "opacity-70" : "opacity-0 focus-visible:opacity-100 group-hover:opacity-70",
          )}
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </div>
    </TargetMenu>
  );
}
