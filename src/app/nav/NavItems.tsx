import { ChevronDown, Wrench } from "lucide-react";
import { Popover } from "radix-ui";
import { Suspense, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/components/cn";
import { Tooltip } from "@/components/Tooltip";
import { navigate } from "@/extensions/actions";
import type { RepoSummary } from "@/ipc/types";
import { type NavView, useNavigation } from "./views";

function NavBadge({ view, repoId }: { view: NavView; repoId: string }) {
  const Badge = view.view?.badge;
  if (!Badge) return null;
  return (
    <Suspense>
      <Badge repoId={repoId} />
    </Suspense>
  );
}

/** Guided: labelled tabs, with the advanced tools described in one menu. */
export function NavTabs({ repo }: { repo: RepoSummary }) {
  const { t } = useTranslation();
  const { main, tools, current } = useNavigation(repo);
  const strip = useRef<HTMLDivElement>(null);
  const currentId = current?.id;
  // The strip scrolls when the window is too narrow: keep the current view in sight.
  useEffect(() => {
    if (!currentId) return;
    strip.current
      ?.querySelector("[aria-current=page]")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [currentId]);
  return (
    <nav
      aria-label={t("shell:views")}
      className="@container flex h-tabbar shrink-0 items-stretch gap-1 border-line border-b bg-surface px-3"
    >
      <div ref={strip} className="flex min-w-0 items-stretch gap-0.5 overflow-x-auto scroll-hidden">
        {main.map((view) => (
          <button
            key={view.id}
            type="button"
            aria-current={current?.id === view.id ? "page" : undefined}
            onClick={() => navigate(view.id)}
            className="group relative flex shrink-0 items-center gap-2 px-2 text-muted hover:text-fg focus-visible:-outline-offset-2 aria-[current=page]:font-semibold aria-[current=page]:text-fg @min-[1080px]:px-2.5"
          >
            {/* On a narrow window the names matter more than the icons. */}
            <view.icon
              className="hidden size-icon group-aria-[current=page]:text-accent-text @min-[1080px]:block"
              aria-hidden
            />
            {t(view.title)}
            <NavBadge view={view} repoId={repo.id} />
            <span className="absolute inset-x-2 bottom-0 h-[3px] rounded-t-full bg-accent opacity-0 group-aria-[current=page]:opacity-100" />
          </button>
        ))}
      </div>
      {tools.length > 0 && <ToolsMenu tools={tools} current={current} />}
    </nav>
  );
}

function ToolsMenu({ tools, current }: { tools: NavView[]; current: NavView | undefined }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const active = tools.find((tool) => tool.id === current?.id);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        className={cn(
          "group relative ml-auto flex shrink-0 items-center gap-2 px-2.5 text-muted hover:text-fg focus-visible:-outline-offset-2",
          active && "font-semibold text-fg",
        )}
      >
        <Wrench className="size-icon" aria-hidden />
        {active ? t(active.title) : t("shell:tools")}
        <ChevronDown
          className="size-3.5 transition-transform group-data-[state=open]:rotate-180"
          aria-hidden
        />
        {active && <span className="absolute inset-x-2 bottom-0 h-[3px] rounded-t-full bg-accent" />}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          collisionPadding={12}
          className="z-50 max-h-(--radix-popover-content-available-height) w-[620px] max-w-[calc(100vw-24px)] animate-[pop-in_130ms_ease-out] overflow-auto rounded-panel border border-line bg-raised p-2 shadow-raised outline-none"
        >
          <ul className="grid grid-cols-2 gap-1">
            {tools.map((tool) => (
              <li key={tool.id}>
                <button
                  type="button"
                  aria-current={active?.id === tool.id ? "page" : undefined}
                  onClick={() => {
                    setOpen(false);
                    navigate(tool.id);
                  }}
                  className="flex h-full w-full items-start gap-3 rounded-control p-2.5 text-left hover:bg-hover aria-[current=page]:bg-selected"
                >
                  <tool.icon className="mt-0.5 size-[18px] shrink-0 text-accent-text" aria-hidden />
                  <span>
                    <span className="block font-medium">{t(tool.title)}</span>
                    {tool.description && (
                      <span className="block text-pretty text-muted text-sm">{t(tool.description)}</span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Compact: every view as an icon, with its name and shortcut in the tooltip. */
export function NavRail({ repo }: { repo: RepoSummary }) {
  const { t } = useTranslation();
  const { main, tools, current } = useNavigation(repo);
  const item = (view: NavView) => (
    <Tooltip key={view.id} content={t(view.title)} shortcut={view.shortcut} side="right">
      <button
        type="button"
        aria-label={t(view.title)}
        aria-current={current?.id === view.id ? "page" : undefined}
        onClick={() => navigate(view.id)}
        className="relative flex size-[30px] shrink-0 items-center justify-center rounded-control text-chrome-muted hover:bg-chrome-hover hover:text-chrome-fg aria-[current=page]:bg-chrome-active aria-[current=page]:text-chrome-fg"
      >
        <view.icon className="size-[16px]" aria-hidden />
      </button>
    </Tooltip>
  );
  return (
    <nav
      aria-label={t("shell:views")}
      className="flex min-h-0 flex-1 flex-col items-center gap-0.5 overflow-y-auto scroll-hidden"
    >
      {main.map(item)}
      {tools.length > 0 && <div className="my-1.5 h-px w-5 shrink-0 bg-chrome-line" />}
      {tools.map(item)}
    </nav>
  );
}

/** Visual: a labelled column on the dark chrome. Tools fold under one heading. */
export function NavList({ repo }: { repo: RepoSummary }) {
  const { t } = useTranslation();
  const { main, tools, current } = useNavigation(repo);
  const [open, setOpen] = useState(false);
  const showTools = open || tools.some((tool) => tool.id === current?.id);
  const item = (view: NavView) => (
    <button
      key={view.id}
      type="button"
      aria-current={current?.id === view.id ? "page" : undefined}
      onClick={() => navigate(view.id)}
      className="flex h-[30px] w-full shrink-0 items-center gap-2.5 rounded-control px-2.5 text-left text-chrome-muted hover:bg-chrome-hover hover:text-chrome-fg aria-[current=page]:bg-chrome-active aria-[current=page]:font-semibold aria-[current=page]:text-chrome-fg"
    >
      <view.icon className="size-icon shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{t(view.title)}</span>
      <NavBadge view={view} repoId={repo.id} />
    </button>
  );
  return (
    <nav aria-label={t("shell:views")} className="flex shrink-0 flex-col gap-px px-2">
      {main.filter((view) => view.id !== "branches" && view.id !== "tags" && view.id !== "stashes").map(item)}
      <button
        type="button"
        aria-expanded={showTools}
        onClick={() => setOpen(!showTools)}
        className="flex h-[30px] items-center gap-2.5 rounded-control px-2.5 text-chrome-muted hover:bg-chrome-hover hover:text-chrome-fg"
      >
        <Wrench className="size-icon" aria-hidden />
        {t("shell:tools")}
        <ChevronDown
          className={cn("ml-auto size-3.5 transition-transform", !showTools && "-rotate-90")}
          aria-hidden
        />
      </button>
      {showTools && <div className="flex flex-col gap-px pl-2.5">{tools.map(item)}</div>}
    </nav>
  );
}
