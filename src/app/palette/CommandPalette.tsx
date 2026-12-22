import { Command } from "cmdk";
import { ArrowRight, FolderGit2, SlidersHorizontal } from "lucide-react";
import { Dialog } from "radix-ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/components/cn";
import { overlayClass } from "@/components/Dialog";
import { Kbd } from "@/components/Kbd";
import type { IconType } from "@/components/types";
import { availableCommands, executeCommand, getAppContext, navigate } from "@/extensions/actions";
import { getRegistry } from "@/extensions/registry";
import type { RepoContext } from "@/extensions/types";
import { useRepositories } from "@/ipc/repo";
import { useUi } from "@/stores/ui";
import { useWorkspace } from "@/stores/workspace";
import { allViews } from "../nav/views";
import { matchText } from "./match";

/** Everything the application can do, found by typing. */
export function CommandPalette() {
  const { t } = useTranslation("shell");
  const open = useUi((state) => state.paletteOpen);
  const set = useUi((state) => state.set);
  return (
    <Dialog.Root open={open} onOpenChange={(next) => set({ paletteOpen: next })}>
      <Dialog.Portal>
        <Dialog.Overlay className={overlayClass} />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-[12vh] left-1/2 z-40 w-[640px] max-w-[calc(100vw-32px)] -translate-x-1/2 animate-[fade-in_120ms_ease-out] overflow-hidden rounded-panel border border-line bg-raised shadow-raised outline-none"
        >
          <Dialog.Title className="sr-only">{t("palette.title")}</Dialog.Title>
          <Palette onDone={() => set({ paletteOpen: false })} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Palette({ onDone }: { onDone: () => void }) {
  const { t, i18n } = useTranslation("shell");
  const [search, setSearch] = useState(() => useUi.getState().paletteQuery);
  const repositories = useRepositories();
  const openTab = useWorkspace((state) => state.openTab);
  const openSettings = useUi((state) => state.openSettings);
  // Read once: the palette is modal, so what is available cannot change under it.
  const [ctx] = useState(getAppContext);
  // English titles are searched too, since many people know git's own words.
  const english = i18n.getFixedT("en");
  const run = (action: () => unknown) => () => {
    onDone();
    // Runs after the palette has given the focus back, so that a dialog can take it.
    setTimeout(() => void action(), 0);
  };
  const views = ctx.repo
    ? allViews().filter(({ view, nav }) => nav !== "hidden" && (view?.when?.(ctx as RepoContext) ?? true))
    : [];

  return (
    <Command
      label={t("palette.title")}
      filter={(_, query, keywords) => matchText(keywords ?? [], query)}
      className="flex flex-col"
    >
      <Command.Input
        autoFocus
        value={search}
        onValueChange={setSearch}
        placeholder={t("palette.placeholder")}
        className="h-14 w-full border-line border-b bg-transparent px-5 text-lg outline-none placeholder:text-subtle compact:h-10 compact:px-3.5"
      />
      <Command.List className="max-h-[min(440px,60vh)] scroll-py-2 overflow-y-auto p-1.5 [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-sm [&_[cmdk-group-heading]]:text-subtle">
        <Command.Empty className="px-4 py-10 text-center text-muted">{t("palette.none")}</Command.Empty>
        <Command.Group heading={t("palette.commands")}>
          {availableCommands(ctx).map((command) => (
            <Item
              key={command.id}
              id={command.id}
              icon={command.icon ?? ArrowRight}
              label={t(command.title)}
              keywords={[english(command.title), command.id, ...(command.keywords ?? [])]}
              shortcut={command.shortcut}
              danger={command.danger}
              onSelect={run(() => executeCommand(command, ctx))}
            />
          ))}
        </Command.Group>
        {views.length > 0 && (
          <Command.Group heading={t("palette.views")}>
            {views.map((view) => (
              <Item
                key={view.id}
                id={`view:${view.id}`}
                icon={view.icon}
                label={t(view.title)}
                keywords={[english(view.title), view.description ? t(view.description) : ""]}
                shortcut={view.shortcut}
                onSelect={run(() => navigate(view.id))}
              />
            ))}
          </Command.Group>
        )}
        <Command.Group heading={t("palette.repositories")}>
          {repositories.map((repo) => (
            <Item
              key={repo.id}
              id={`repo:${repo.id}`}
              icon={FolderGit2}
              label={repo.name}
              hint={repo.branch ?? undefined}
              keywords={[repo.path, repo.branch ?? ""]}
              onSelect={run(() => openTab(repo.id))}
            />
          ))}
        </Command.Group>
        <Command.Group heading={t("settings")}>
          {getRegistry().settings.map((panel) => (
            <Item
              key={panel.id}
              id={`settings:${panel.id}`}
              icon={panel.icon ?? SlidersHorizontal}
              label={t(panel.title)}
              hint={t("settings")}
              keywords={[english(panel.title), t("settings")]}
              onSelect={run(() => openSettings(panel.id))}
            />
          ))}
        </Command.Group>
      </Command.List>
    </Command>
  );
}

interface ItemProps {
  id: string;
  icon: IconType;
  label: string;
  hint?: string;
  keywords: string[];
  shortcut?: string;
  danger?: boolean;
  onSelect: () => void;
}

function Item({ id, icon: Icon, label, hint, keywords, shortcut, danger, onSelect }: ItemProps) {
  return (
    <Command.Item
      value={id}
      keywords={[label, ...keywords]}
      onSelect={onSelect}
      className={cn(
        "flex h-10 items-center gap-3 rounded-row px-3 data-[selected=true]:bg-selected compact:h-row compact:gap-2",
        danger && "text-danger",
      )}
    >
      <Icon className={cn("size-icon shrink-0", !danger && "text-muted")} aria-hidden />
      <span className="truncate">{label}</span>
      {hint && <span className="min-w-0 truncate text-sm text-subtle">{hint}</span>}
      {shortcut && <Kbd binding={shortcut} className="ml-auto" />}
    </Command.Item>
  );
}
