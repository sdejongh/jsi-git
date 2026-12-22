import type { TFunction } from "i18next";
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpFromLine,
  ChevronDown,
  CloudUpload,
  GitBranch,
  type LucideIcon,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, IconButton } from "@/components/Button";
import { cn } from "@/components/cn";
import { Menu } from "@/components/Menu";
import { RelativeTime } from "@/components/Text";
import { Tooltip } from "@/components/Tooltip";
import type { IconType, MenuEntry } from "@/components/types";
import { availableCommands, executeCommand } from "@/extensions/actions";
import type { Repository } from "@/ipc/types";
import { useBackgroundFetch, useRunningOperation } from "@/stores/operations";
import { phaseLabel } from "../activity/phase";
import { BranchSwitcher, headLabel } from "./BranchSwitcher";
import { ActivityButton, HeaderProgress, PaletteButton, RepoMenuButton, UndoButtons } from "./HeaderParts";
import { SyncTrack } from "./SyncTrack";
import { type NextStep, runFetch, runPull, runPush, useNextStep } from "./useSync";

const stepIcons: Record<NextStep, LucideIcon> = {
  resolve: TriangleAlert,
  pull: ArrowDownToLine,
  push: ArrowUpFromLine,
  publish: CloudUpload,
  fetch: RefreshCw,
};

/** Guided: one recommended action, spelled out, with the others one click away. */
export function GuidedHeader({ repo }: { repo: Repository }) {
  const { t } = useTranslation("shell");
  const next = useNextStep(repo);
  const running = useRunningOperation(repo.id);
  const Icon = stepIcons[next.step];
  const primary = next.step !== "fetch";
  return (
    <header className="relative flex h-header shrink-0 items-center gap-3 border-line border-b bg-surface px-4">
      <BranchSwitcher repo={repo} className="h-12 max-w-[340px] shrink gap-3 px-2.5 text-left hover:bg-hover">
        <GitBranch className="size-5 shrink-0 text-accent-text" aria-hidden />
        <span className="min-w-0">
          <span className="block text-muted text-xs">{t("branch.currentLabel")}</span>
          <span className="block truncate font-semibold text-base">
            {headLabel(repo, t("branch.detached"))}
          </span>
        </span>
      </BranchSwitcher>
      <div className="h-8 w-px bg-line" />
      <SyncTrack
        ahead={repo.ahead}
        behind={repo.behind}
        active={running ? (next.step === "push" ? "out" : "in") : null}
        className="max-[1100px]:hidden"
      />
      <div className="flex shrink-0">
        <Button
          variant={primary ? "primary" : "secondary"}
          icon={running ? undefined : Icon}
          loading={Boolean(running)}
          onClick={() => void next.run()}
          className="rounded-r-none"
        >
          {running ? (phaseLabel(running) ?? running.title) : next.label}
        </Button>
        <Menu
          align="end"
          trigger={
            <Button
              variant={primary ? "primary" : "secondary"}
              aria-label={t("sync.more")}
              className="rounded-l-none border-l border-l-current/25 px-2"
            >
              <ChevronDown className="size-4" aria-hidden />
            </Button>
          }
          entries={() => [
            {
              id: "fetch",
              label: t("sync.fetch"),
              icon: RefreshCw,
              shortcut: "mod+shift+f",
              onSelect: () => void runFetch(repo),
            },
            {
              id: "pull",
              label: t("sync.pull"),
              icon: ArrowDownToLine,
              shortcut: "mod+shift+l",
              hint: repo.behind > 0 ? `↓${repo.behind}` : undefined,
              onSelect: () => void runPull(repo),
            },
            {
              id: "push",
              label: repo.upstream ? t("sync.push") : t("sync.publish"),
              icon: ArrowUpFromLine,
              shortcut: "mod+shift+p",
              hint: repo.ahead > 0 ? `↑${repo.ahead}` : undefined,
              onSelect: () => void runPush(repo),
            },
            ...syncCommands(t),
          ]}
        />
      </div>
      <LastFetch repo={repo} className="max-[1300px]:hidden" />
      <div className="ml-auto flex min-w-0 items-center gap-1">
        <PaletteButton className="mr-1 w-60 max-[1300px]:w-40" />
        <UndoButtons repo={repo} />
        <ActivityButton />
        <RepoMenuButton repo={repo} />
      </div>
      <HeaderProgress repo={repo} />
    </header>
  );
}

/** What features add under fetch, pull and push. */
function syncCommands(t: TFunction<"shell">): MenuEntry[] {
  const commands = availableCommands()
    .filter((command) => command.syncMenu !== undefined)
    .sort((a, b) => (a.syncMenu ?? 0) - (b.syncMenu ?? 0));
  if (commands.length === 0) return [];
  return [
    { type: "separator", id: "features" },
    ...commands.map((command) => ({
      id: command.id,
      label: t(command.title),
      icon: command.icon,
      shortcut: command.shortcut,
      onSelect: () => void executeCommand(command),
    })),
  ];
}

function LastFetch({ repo, className }: { repo: Repository; className?: string }) {
  const { t } = useTranslation("shell");
  const inBackground = useBackgroundFetch(repo.id);
  if (!repo.loaded) return null;
  return (
    <span className={cn("min-w-0 truncate text-muted text-sm", className)}>
      {inBackground ? (
        t("sync.inBackground")
      ) : repo.upstream === null && repo.branch !== null ? (
        t("sync.noUpstream")
      ) : repo.upstreamGone ? (
        t("sync.upstreamGone")
      ) : repo.lastFetch === null ? (
        t("sync.neverFetched")
      ) : (
        <>
          {t("sync.lastFetch")} <RelativeTime value={repo.lastFetch} />
        </>
      )}
    </span>
  );
}

/** Compact: one line, counts next to arrows, everything else through the keyboard. */
export function CompactHeader({ repo }: { repo: Repository }) {
  const { t } = useTranslation("shell");
  return (
    <header className="relative flex h-header shrink-0 items-center gap-1 border-line border-b bg-canvas px-1.5">
      <BranchSwitcher repo={repo} className="h-control max-w-72 px-2 hover:bg-hover" />
      <div className="mx-1 h-4 w-px bg-line" />
      <SyncCount
        icon={ArrowDown}
        count={repo.behind}
        label={t("sync.pull")}
        shortcut="mod+shift+l"
        onClick={() => void runPull(repo)}
      />
      <SyncCount
        icon={ArrowUp}
        count={repo.ahead}
        label={repo.upstream ? t("sync.push") : t("sync.publish")}
        shortcut="mod+shift+p"
        onClick={() => void runPush(repo)}
      />
      <IconButton
        icon={RefreshCw}
        label={t("sync.fetch")}
        shortcut="mod+shift+f"
        onClick={() => void runFetch(repo)}
      />
      <UndoButtons repo={repo} />
      <div className="min-w-2 flex-1" />
      <PaletteButton className="w-64 shrink" />
      <RepoMenuButton repo={repo} />
      <HeaderProgress repo={repo} />
    </header>
  );
}

function SyncCount({
  icon: Icon,
  count,
  label,
  shortcut,
  onClick,
}: {
  icon: LucideIcon;
  count: number;
  label: string;
  shortcut: string;
  onClick: () => void;
}) {
  return (
    <Tooltip content={label} shortcut={shortcut}>
      <button
        type="button"
        aria-label={`${label} (${count})`}
        onClick={onClick}
        className={cn(
          "tabular flex h-control items-center gap-1 rounded-control px-2 hover:bg-hover hover:text-fg",
          count > 0 ? "font-semibold text-fg" : "text-subtle",
        )}
      >
        <Icon className="size-icon" aria-hidden />
        {count}
      </button>
    </Tooltip>
  );
}

/** Visual: a toolbar of labelled icons on the dark chrome, which features can extend. */
export function VisualHeader({ repo }: { repo: Repository }) {
  const { t } = useTranslation("shell");
  const running = useRunningOperation(repo.id);
  const extra = availableCommands()
    .filter((command) => command.toolbar !== undefined)
    .sort((a, b) => (a.toolbar ?? 0) - (b.toolbar ?? 0));
  return (
    <header className="relative flex h-header shrink-0 items-center gap-1 border-chrome-line border-b bg-chrome px-3 text-chrome-fg">
      <BranchSwitcher
        repo={repo}
        className="h-11 max-w-64 shrink gap-2.5 bg-chrome-hover px-3 text-left hover:bg-chrome-active"
      >
        <span className="min-w-0">
          <span className="block text-chrome-muted text-xs">{t("branch.currentLabel")}</span>
          <span className="block truncate font-semibold">{headLabel(repo, t("branch.detached"))}</span>
        </span>
      </BranchSwitcher>
      <div className="ml-2 flex min-w-0 items-center gap-0.5">
        <ToolbarButton
          icon={RefreshCw}
          label={t("sync.fetch")}
          onClick={() => void runFetch(repo)}
          spin={Boolean(running)}
        />
        <ToolbarButton
          icon={ArrowDownToLine}
          label={t("sync.pull")}
          count={repo.behind}
          onClick={() => void runPull(repo)}
        />
        <ToolbarButton
          icon={repo.upstream ? ArrowUpFromLine : CloudUpload}
          label={repo.upstream ? t("sync.push") : t("sync.publish")}
          count={repo.ahead}
          onClick={() => void runPush(repo)}
        />
        {extra.length > 0 && <div className="mx-1.5 h-7 w-px bg-chrome-line" />}
        {extra.map((command) => (
          <ToolbarButton
            key={command.id}
            icon={command.icon ?? RefreshCw}
            label={t(command.toolbarTitle ?? command.title)}
            onClick={() => void executeCommand(command)}
          />
        ))}
      </div>
      <div className="ml-auto flex min-w-0 items-center gap-1">
        <PaletteButton tone="chrome" className="mr-1 w-52" />
        <UndoButtons repo={repo} tone="chrome" />
        <ActivityButton tone="chrome" />
        <RepoMenuButton repo={repo} tone="chrome" />
      </div>
      <HeaderProgress repo={repo} />
    </header>
  );
}

function ToolbarButton({
  icon: Icon,
  label,
  count = 0,
  spin,
  onClick,
}: {
  icon: IconType;
  label: string;
  count?: number;
  spin?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={count > 0 ? `${label} (${count})` : undefined}
      className="relative flex h-11 min-w-[58px] flex-col items-center justify-center gap-1 rounded-control px-2 text-chrome-muted text-xs hover:bg-chrome-hover hover:text-chrome-fg"
    >
      <Icon className={cn("size-[18px]", spin && "animate-spin")} aria-hidden />
      <span className="max-w-20 truncate leading-none">{label}</span>
      {count > 0 && (
        <span className="tabular absolute top-0.5 left-1/2 ml-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 font-semibold text-[10px] text-accent-fg leading-none">
          {count}
        </span>
      )}
    </button>
  );
}
