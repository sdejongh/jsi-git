import { useDroppable } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  CircleDashed,
  Copy,
  FolderDown,
  FolderPlus,
  FolderSearch,
  FolderSymlink,
  ListTree,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RefreshCw,
  Settings,
  ShieldQuestion,
  Trash2,
  TriangleAlert,
  Unlink,
} from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { Avatar } from "@/components/Avatar";
import { IconButton } from "@/components/Button";
import { cn } from "@/components/cn";
import { SkeletonRows } from "@/components/Feedback";
import { SearchInput } from "@/components/Input";
import { Menu } from "@/components/Menu";
import { toast } from "@/components/Toast";
import { Tooltip } from "@/components/Tooltip";
import type { MenuEntry } from "@/components/types";
import { guard, hasCommand, runCommand } from "@/extensions/actions";
import { TargetMenu } from "@/extensions/targets";
import {
  collapseGroup,
  deleteGroup,
  forgetRepository,
  moveGroup,
  moveRepository,
  useRegistry,
  useRepositories,
} from "@/ipc/repo";
import type { RepoGroup, Repository } from "@/ipc/types";
import { useRunningOperation } from "@/stores/operations";
import { useSettings } from "@/stores/settings";
import { useUi } from "@/stores/ui";
import { useWorkspace } from "@/stores/workspace";
import { headLabel } from "../header/BranchSwitcher";
import { fold } from "../palette/match";
import { fetchAll } from "./bulk";
import { editGroup, renameInList } from "./GroupDialog";

interface Section {
  group: RepoGroup | null;
  repos: Repository[];
}

function useSections(search: string): { sections: Section[]; isPending: boolean; total: number } {
  const { data, isPending } = useRegistry();
  const all = useRepositories();
  const wanted = fold(search.trim());
  const repos = all.filter((repo) => fold(`${repo.name} ${repo.branch ?? ""} ${repo.path}`).includes(wanted));
  const sections = [...data.groups, null]
    .map((group) => ({ group, repos: repos.filter((repo) => repo.groupId === (group?.id ?? null)) }))
    .filter((section) => section.repos.length > 0 || (section.group !== null && wanted === ""));
  return { sections, isPending, total: all.length };
}

export function useAddEntries(): MenuEntry[] {
  const { t } = useTranslation("shell");
  const commands: MenuEntry[] = [
    { id: "repo.add", label: t("sidebar.open"), icon: FolderSearch, shortcut: "mod+o" },
    { id: "repo.clone", label: t("sidebar.clone"), icon: FolderDown },
    { id: "repo.create", label: t("sidebar.create"), icon: FolderPlus },
  ]
    .filter(({ id }) => hasCommand(id))
    .map((entry) => ({ ...entry, onSelect: () => void runCommand(entry.id) }));
  return [
    ...commands,
    { type: "separator", id: "groups" },
    { id: "group", label: t("sidebar.newGroup"), icon: ListTree, onSelect: () => void editGroup() },
  ];
}

/** Arrow keys move between repositories, so the list takes a single Tab stop. */
function onArrowKeys(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-repo-row]")];
  const index = rows.indexOf(document.activeElement as HTMLElement);
  if (index === -1) return;
  event.preventDefault();
  rows[Math.min(rows.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
}

/** Every repository, with its state. Wide in Guided and Compact, a column of tiles in Visual by default. */
export function Sidebar() {
  const { t } = useTranslation("shell");
  const { mode, sidebarCollapsed, toggleSidebar } = useSettings();
  const openSettings = useUi((state) => state.openSettings);
  const [search, setSearch] = useState("");
  const collapsed = sidebarCollapsed[mode];
  const { sections, isPending, total } = useSections(collapsed ? "" : search);
  const entries = useAddEntries();

  if (collapsed) {
    return (
      <aside
        aria-label={t("sidebar.title")}
        className="flex w-[60px] shrink-0 flex-col items-center gap-1.5 border-chrome-line border-r bg-chrome py-2 text-chrome-fg compact:w-11"
      >
        <IconButton
          icon={PanelLeftOpen}
          variant="chrome"
          label={t("sidebar.expand")}
          onClick={toggleSidebar}
        />
        {/* biome-ignore lint/a11y/noStaticElementInteractions: arrow keys are an addition to Tab */}
        <div
          className="flex min-h-0 flex-1 flex-col items-center gap-2 overflow-y-auto px-1 pt-1 scroll-hidden"
          onKeyDown={onArrowKeys}
        >
          {sections.map(({ group, repos }, i) => (
            <div key={group?.id ?? "none"} className="flex flex-col items-center gap-2">
              {i > 0 && repos.length > 0 && <div className="h-px w-6 bg-chrome-line" />}
              {repos.map((repo) => (
                <RepoTile key={repo.id} repo={repo} group={group} />
              ))}
            </div>
          ))}
        </div>
        <Menu
          side="right"
          trigger={<IconButton icon={Plus} variant="chrome" label={t("sidebar.add")} tooltip={false} />}
          entries={entries}
        />
        <IconButton icon={Settings} variant="chrome" label={t("settings")} onClick={() => openSettings()} />
      </aside>
    );
  }

  return (
    <aside
      aria-label={t("sidebar.title")}
      className="flex w-[272px] shrink-0 flex-col border-chrome-line border-r bg-chrome text-chrome-fg compact:w-[208px] visual:w-[248px] max-[1100px]:w-[232px] max-[1100px]:compact:w-[176px]"
    >
      <div className="flex h-tabbar shrink-0 items-center gap-0.5 pr-1.5 pl-4 compact:pl-2.5">
        <h2 className="min-w-0 flex-1 truncate font-semibold">{t("sidebar.title")}</h2>
        <Menu
          align="end"
          trigger={
            <IconButton size="sm" icon={Plus} variant="chrome" label={t("sidebar.add")} tooltip={false} />
          }
          entries={entries}
        />
        <IconButton
          size="sm"
          icon={PanelLeftClose}
          variant="chrome"
          label={t("sidebar.collapse")}
          shortcut="mod+b"
          onClick={toggleSidebar}
        />
      </div>
      <div className="shrink-0 px-3 pb-2 compact:px-1.5 compact:pb-1">
        <SearchInput tone="chrome" label={t("sidebar.search")} value={search} onValueChange={setSearch} />
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: arrow keys are an addition to Tab */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 compact:px-1" onKeyDown={onArrowKeys}>
        {isPending && <SkeletonRows />}
        {!isPending && sections.length === 0 && (
          <p className="px-3 py-6 text-center text-chrome-muted text-sm">
            {total === 0 ? t("sidebar.empty") : t("sidebar.noMatch", { search })}
          </p>
        )}
        {sections.map((section) => (
          <GroupSection key={section.group?.id ?? "none"} {...section} />
        ))}
      </div>
      <footer className="flex shrink-0 items-center gap-1 border-chrome-line border-t p-2 compact:p-1">
        <button
          type="button"
          onClick={() => void fetchAll()}
          className="flex h-control min-w-0 flex-1 items-center gap-2 rounded-control px-2 text-chrome-muted text-sm hover:bg-chrome-hover hover:text-chrome-fg"
        >
          <RefreshCw className="size-icon shrink-0" aria-hidden />
          <span className="truncate">{t("sidebar.fetchAll")}</span>
        </button>
        <IconButton
          icon={Settings}
          variant="chrome"
          label={t("settings")}
          shortcut="mod+,"
          onClick={() => openSettings()}
        />
      </footer>
    </aside>
  );
}

function GroupSection({ group, repos }: Section) {
  const { t } = useTranslation("shell");
  const ungrouped = "sidebar.ungrouped";
  const ungroupedCollapsed = useSettings((state) => state.collapsedSections.includes(ungrouped));
  const collapsed = group ? group.collapsed : ungroupedCollapsed;
  const toggleSection = useSettings((state) => state.toggleSection);
  const groups = useRegistry().data.groups;
  const index = groups.findIndex((item) => item.id === group?.id);
  const { setNodeRef, isOver, active } = useDroppable({
    id: `group:${group?.id ?? "none"}`,
    data: { sort: "group", groupId: group?.id ?? null },
  });
  const receiving = isOver && active?.data.current?.sort === "repo";
  const title = (
    <button
      type="button"
      ref={setNodeRef}
      aria-expanded={!collapsed}
      onClick={() =>
        group ? void guard(null, () => collapseGroup(group.id, !collapsed)) : toggleSection(ungrouped)
      }
      className={cn(
        "flex h-8 w-full items-center gap-1 rounded-control px-1 text-left font-medium text-chrome-muted text-sm hover:text-chrome-fg compact:h-6",
        receiving && "bg-chrome-active text-chrome-fg outline-2 outline-focus -outline-offset-2",
      )}
    >
      <ChevronRight className={cn("size-3.5 transition-transform", !collapsed && "rotate-90")} aria-hidden />
      <span className="min-w-0 flex-1 truncate">{group?.name ?? t("sidebar.ungrouped")}</span>
      {collapsed && <span className="tabular px-1.5">{repos.length}</span>}
    </button>
  );
  return (
    <section className="mt-1.5 compact:mt-0.5">
      {group ? (
        <TargetMenu
          type="repositoryGroup"
          target={{ group }}
          before={() => [
            {
              id: "fetch",
              label: t("sidebar.fetchGroup"),
              icon: RefreshCw,
              onSelect: () => void fetchAll(group.id),
            },
            {
              id: "rename",
              label: t("sidebar.renameGroup"),
              icon: Pencil,
              onSelect: () => void editGroup(group),
            },
            {
              id: "up",
              label: t("sidebar.moveGroupUp"),
              icon: ArrowUp,
              disabled: index < 1,
              onSelect: () => void guard(null, () => moveGroup(group.id, groups[index - 1]?.id ?? null)),
            },
            {
              id: "down",
              label: t("sidebar.moveGroupDown"),
              icon: ArrowDown,
              disabled: index === groups.length - 1,
              onSelect: () => void guard(null, () => moveGroup(group.id, groups[index + 2]?.id ?? null)),
            },
            {
              id: "delete",
              label: t("sidebar.deleteGroup"),
              icon: Trash2,
              onSelect: () => void guard(null, () => deleteGroup(group.id)),
            },
          ]}
        >
          {title}
        </TargetMenu>
      ) : (
        title
      )}
      {!collapsed && (
        <SortableContext
          items={repos.map((repo) => `repo:${repo.id}`)}
          strategy={verticalListSortingStrategy}
        >
          {repos.map((repo) => (
            <RepoRow key={repo.id} repo={repo} />
          ))}
        </SortableContext>
      )}
      {!collapsed && repos.length === 0 && (
        <p className="px-6 py-2 text-chrome-muted text-sm">{t("sidebar.emptyGroup")}</p>
      )}
    </section>
  );
}

function useRepoEntries(repo: Repository): () => MenuEntry[] {
  const { t } = useTranslation("shell");
  const { data } = useRegistry();
  const move = (groupId: string | null) => guard(repo.id, () => moveRepository(repo.id, groupId, null));
  return () => [
    {
      id: "copy-path",
      label: t("sidebar.copyPath"),
      icon: Copy,
      onSelect: () => void navigator.clipboard.writeText(repo.path),
    },
    {
      id: "rename",
      label: t("sidebar.renameRepository"),
      icon: Pencil,
      onSelect: () => void renameInList(repo),
    },
    {
      id: "move",
      label: t("sidebar.moveTo"),
      icon: FolderSymlink,
      children: [...data.groups, null].map((group) => ({
        id: group?.id ?? "none",
        label: group?.name ?? t("sidebar.ungrouped"),
        checked: repo.groupId === (group?.id ?? null),
        onSelect: () => void move(group?.id ?? null),
      })),
    },
    {
      id: "forget",
      label: t("sidebar.forget"),
      icon: Unlink,
      onSelect: () =>
        void guard(repo.id, async () => {
          await forgetRepository(repo.id);
          toast({
            title: t("sidebar.forgotten", { name: repo.name }),
            description: t("sidebar.forgottenHelp"),
          });
        }),
    },
  ];
}

/** Conflicts first, then an unfinished operation, a missing folder, changes, and the distance to the remote. */
function RepoState({ repo }: { repo: Repository }) {
  const { t } = useTranslation("shell");
  const running = useRunningOperation(repo.id);
  if (running)
    return (
      <RefreshCw className="size-3.5 shrink-0 animate-spin text-chrome-muted" aria-label={running.title} />
    );
  if (repo.missing || !repo.loaded) return null;
  return (
    <span className="tabular flex shrink-0 items-center gap-2 text-chrome-muted text-sm compact:gap-1.5">
      {repo.behind > 0 && (
        <span title={t("sidebar.behind", { count: repo.behind })}>
          <span className="sr-only">{t("sidebar.behind", { count: repo.behind })}</span>
          <span aria-hidden>↓{repo.behind}</span>
        </span>
      )}
      {repo.ahead > 0 && (
        <span title={t("sidebar.ahead", { count: repo.ahead })}>
          <span className="sr-only">{t("sidebar.ahead", { count: repo.ahead })}</span>
          <span aria-hidden>↑{repo.ahead}</span>
        </span>
      )}
      {repo.conflicts > 0 ? (
        <span
          title={t("sidebar.conflicts", { count: repo.conflicts })}
          className="flex h-5 items-center gap-1 rounded-full bg-conflict-soft px-1.5 font-semibold text-conflict text-xs compact:h-4"
        >
          <TriangleAlert className="size-3" aria-label={t("sidebar.conflicts", { count: repo.conflicts })} />
          {repo.conflicts}
        </span>
      ) : (
        repo.changes > 0 && (
          <span
            title={t("sidebar.changes", { count: repo.changes })}
            className="flex h-5 min-w-5 items-center justify-center rounded-full bg-chrome-fg/12 px-1.5 font-semibold text-chrome-fg text-xs compact:h-4"
          >
            <span className="sr-only">{t("sidebar.changes", { count: repo.changes })}</span>
            <span aria-hidden>{repo.changes}</span>
          </span>
        )
      )}
    </span>
  );
}

function secondLine(repo: Repository, t: (key: string) => string): string {
  if (repo.missing) return t("sidebar.missing");
  if (!repo.trusted) return t("sidebar.untrusted");
  if (repo.error && !repo.loaded) return t("sidebar.unreadable");
  if (!repo.loaded) return "…";
  if (repo.operation) return t(`operation.short.${repo.operation.kind}`);
  return headLabel(repo, t("branch.detached"));
}

function RepoRow({ repo }: { repo: Repository }) {
  const { t } = useTranslation("shell");
  const mode = useSettings((state) => state.mode);
  const openTab = useWorkspace((state) => state.openTab);
  const active = useWorkspace((state) => state.activeTab === repo.id);
  const entries = useRepoEntries(repo);
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({
    id: `repo:${repo.id}`,
    data: { sort: "repo", repoId: repo.id, groupId: repo.groupId },
  });
  return (
    <TargetMenu type="repository" target={{ repo }} before={entries}>
      <button
        ref={setNodeRef}
        type="button"
        data-repo-row
        tabIndex={active ? 0 : -1}
        aria-current={active || undefined}
        title={repo.path}
        onClick={() => openTab(repo.id)}
        {...listeners}
        style={{ transform: CSS.Translate.toString(transform), transition }}
        className={cn(
          "relative flex w-full items-center gap-2.5 rounded-control px-2.5 text-left hover:bg-chrome-hover aria-[current=true]:bg-chrome-active",
          "h-[52px] compact:h-row compact:gap-1.5 compact:px-2 visual:h-11",
          "guided:aria-[current=true]:shadow-[0_1px_3px_rgb(0_0_0/0.1)]",
          repo.missing && "opacity-65",
          isDragging && "z-10 opacity-60",
        )}
      >
        {mode === "visual" && <Avatar name={repo.name} size={28} shape="square" />}
        {mode === "compact" ? (
          <span className="min-w-0 flex-1 truncate">
            {repo.name}
            <span className="ml-1.5 text-chrome-muted text-xs">{secondLine(repo, t)}</span>
          </span>
        ) : (
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium leading-tight">{repo.name}</span>
            <span className="flex items-center gap-1 text-chrome-muted text-xs">
              {repo.missing && <CircleDashed className="size-3 shrink-0" aria-hidden />}
              {!repo.missing && !repo.trusted && <ShieldQuestion className="size-3 shrink-0" aria-hidden />}
              <span className="truncate">{secondLine(repo, t)}</span>
            </span>
          </span>
        )}
        <RepoState repo={repo} />
      </button>
    </TargetMenu>
  );
}

function RepoTile({ repo, group }: { repo: Repository; group: RepoGroup | null }) {
  const { t } = useTranslation("shell");
  const openTab = useWorkspace((state) => state.openTab);
  const active = useWorkspace((state) => state.activeTab === repo.id);
  const entries = useRepoEntries(repo);
  const size = useSettings((state) => (state.mode === "compact" ? 26 : 36));
  const summary = [group?.name, secondLine(repo, t)].filter(Boolean).join(" · ");
  return (
    <TargetMenu type="repository" target={{ repo }} before={entries}>
      <span className="relative inline-flex">
        <Tooltip
          side="right"
          content={
            <span>
              <span className="block font-semibold">{repo.name}</span>
              <span className="block opacity-80">{summary}</span>
            </span>
          }
        >
          <button
            type="button"
            data-repo-row
            aria-label={`${repo.name}, ${summary}`}
            aria-current={active || undefined}
            onClick={() => openTab(repo.id)}
            className={cn(
              "rounded-[30%] p-[3px] outline-offset-0 aria-[current=true]:bg-chrome-fg/90 hover:bg-chrome-active",
              repo.missing && "opacity-45",
            )}
          >
            <Avatar name={repo.name} size={size} shape="square" />
          </button>
        </Tooltip>
        {(repo.conflicts > 0 || repo.changes > 0) && (
          <span
            aria-hidden
            className={cn(
              "tabular pointer-events-none absolute -right-0.5 -bottom-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-bold text-[10px] leading-none ring-2 ring-chrome",
              repo.conflicts > 0 ? "bg-conflict-soft text-conflict" : "bg-chrome-fg text-chrome",
            )}
          >
            {repo.conflicts > 0 ? "!" : repo.changes}
          </span>
        )}
      </span>
    </TargetMenu>
  );
}
