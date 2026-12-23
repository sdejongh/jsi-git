import {
  AppWindow,
  ArrowDownToLine,
  ArrowUpFromLine,
  Contrast,
  GitBranch,
  Info,
  Keyboard,
  Languages,
  LayoutDashboard,
  LayoutList,
  LayoutPanelLeft,
  Palette,
  PanelBottom,
  PanelLeft,
  Redo2,
  RefreshCw,
  RotateCcw,
  Settings,
  ShieldCheck,
  Undo2,
  X,
} from "lucide-react";
import { type AppCommand, defineFeature } from "@/extensions/types";
import { redoOperation, undoOperation } from "@/extensions/undo";
import { type Mode, useSettings } from "@/stores/settings";
import { useUi } from "@/stores/ui";
import { useWorkspace } from "@/stores/workspace";
import { pullThenPush, runFetch, runPull, runPush } from "./header/useSync";
import { ProblemReporter } from "./ProblemReporter";
import { PromptHost } from "./prompts/PromptHost";
import { GitPanel } from "./settings/GitPanel";
import { AboutPanel, AppearancePanel, LanguagePanel, ShortcutsPanel } from "./settings/panels";
import { ToolsPanel } from "./settings/ToolsPanel";
import { TrustPanel } from "./settings/TrustPanel";
import { fetchAll } from "./sidebar/bulk";
import { TrustHost } from "./trust/TrustHost";

const modeCommand = (mode: Mode, icon: AppCommand["icon"]): AppCommand => ({
  id: `shell.mode.${mode}`,
  scope: "app",
  title: `shell:command.mode.${mode}`,
  keywords: ["mode", "layout", "density"],
  icon,
  when: (ctx) => ctx.mode !== mode,
  run: () => useSettings.getState().set({ mode }),
});

/** The shell's own commands and settings, declared the same way as a feature's. */
export const shellFeature = defineFeature({
  id: "shell",
  commands: [
    {
      id: "shell.palette",
      scope: "app",
      title: "shell:palette.title",
      shortcut: "mod+k",
      // Listing the palette inside itself would be noise; the shortcut still works.
      when: () => !useUi.getState().paletteOpen,
      run: () => useUi.getState().openPalette(),
    },
    {
      id: "shell.fetch",
      scope: "repo",
      title: "shell:sync.fetch",
      icon: RefreshCw,
      shortcut: "mod+shift+f",
      run: ({ repo }) => runFetch(repo),
    },
    {
      id: "shell.pull",
      scope: "repo",
      title: "shell:sync.pull",
      icon: ArrowDownToLine,
      shortcut: "mod+shift+l",
      when: ({ repo }) => repo.upstream !== null,
      run: ({ repo }) => runPull(repo),
    },
    {
      id: "shell.push",
      scope: "repo",
      title: "shell:sync.push",
      icon: ArrowUpFromLine,
      shortcut: "mod+shift+p",
      when: ({ repo }) => repo.branch !== null,
      run: ({ repo }) => runPush(repo),
    },
    {
      id: "shell.undo",
      scope: "repo",
      title: "shell:undo.command",
      icon: Undo2,
      shortcut: "mod+z",
      run: ({ repo }) => undoOperation(repo.id),
    },
    {
      id: "shell.redo",
      scope: "repo",
      title: "shell:undo.redoCommand",
      icon: Redo2,
      shortcut: "mod+shift+z",
      run: ({ repo }) => redoOperation(repo.id),
    },
    {
      id: "shell.fetchAll",
      scope: "app",
      title: "shell:sidebar.fetchAll",
      icon: RefreshCw,
      run: () => fetchAll(),
    },
    modeCommand("guided", LayoutPanelLeft),
    modeCommand("compact", LayoutList),
    modeCommand("visual", LayoutDashboard),
    {
      id: "shell.theme",
      scope: "app",
      title: "shell:command.theme",
      keywords: ["dark", "light", "sombre", "clair"],
      icon: Contrast,
      run: () => {
        const dark = document.documentElement.dataset.theme === "dark";
        useSettings.getState().set({ theme: dark ? "light" : "dark" });
      },
    },
    {
      id: "shell.sidebar",
      scope: "app",
      title: "shell:command.sidebar",
      icon: PanelLeft,
      shortcut: "mod+b",
      run: () => useSettings.getState().toggleSidebar(),
    },
    {
      id: "shell.activity",
      scope: "app",
      title: "shell:command.activity",
      keywords: ["log"],
      icon: PanelBottom,
      shortcut: "mod+j",
      run: () => {
        const { activityOpen, set } = useUi.getState();
        set({ activityOpen: !activityOpen });
      },
    },
    {
      id: "shell.nextTab",
      scope: "app",
      title: "shell:command.nextTab",
      shortcut: "mod+tab",
      when: () => useWorkspace.getState().tabs.length > 1,
      run: () => useWorkspace.getState().cycleTab(1),
    },
    {
      id: "shell.previousTab",
      scope: "app",
      title: "shell:command.previousTab",
      shortcut: "mod+shift+tab",
      when: () => useWorkspace.getState().tabs.length > 1,
      run: () => useWorkspace.getState().cycleTab(-1),
    },
    {
      id: "shell.closeTab",
      scope: "repo",
      title: "shell:tabs.close",
      icon: X,
      shortcut: "mod+w",
      run: ({ repo }) => useWorkspace.getState().closeTab(repo.id),
    },
    {
      id: "shell.reopenTab",
      scope: "app",
      title: "shell:tabs.reopen",
      icon: RotateCcw,
      shortcut: "mod+shift+t",
      when: () => useWorkspace.getState().closedTabs.length > 0,
      run: () => useWorkspace.getState().reopenTab(),
    },
    {
      id: "shell.settings",
      scope: "app",
      title: "shell:settings",
      icon: Settings,
      shortcut: "mod+,",
      run: () => useUi.getState().openSettings(),
    },
    {
      id: "shell.shortcuts",
      scope: "app",
      title: "shell:shortcuts.title",
      icon: Keyboard,
      shortcut: "?",
      run: () => useUi.getState().set({ cheatSheetOpen: true }),
    },
  ],
  errorFixes: [
    {
      id: "shell.pullThenPush",
      kind: "nonFastForward",
      title: "shell:sync.pullThenPush",
      run: (_, { repo }) => pullThenPush(repo),
    },
    {
      id: "shell.fetchAfterLease",
      kind: "leaseRejected",
      title: "shell:sync.fetch",
      run: (_, { repo }) => runFetch(repo),
    },
    {
      id: "shell.trust",
      kind: "untrustedRepository",
      title: "shell:trust.answer",
      // The question comes with the tab.
      run: (_, { repo }) => useWorkspace.getState().openTab(repo.id),
    },
    ...(["toolNotFound", "toolFailed"] as const).map((kind) => ({
      id: `shell.choose.${kind}`,
      kind,
      title: "shell:chooseProgram" as const,
      run: () => useUi.getState().openSettings("tools"),
    })),
  ],
  background: [PromptHost, ProblemReporter, TrustHost],
  settings: [
    { id: "appearance", title: "settings:appearance", icon: Palette, order: 10, component: AppearancePanel },
    {
      id: "language",
      title: "settings:language.label",
      icon: Languages,
      order: 20,
      component: LanguagePanel,
    },
    {
      id: "shortcuts",
      title: "settings:shortcuts.label",
      icon: Keyboard,
      order: 30,
      component: ShortcutsPanel,
    },
    { id: "git", title: "settings:git.label", icon: GitBranch, order: 40, component: GitPanel },
    { id: "tools", title: "settings:tools.label", icon: AppWindow, order: 50, component: ToolsPanel },
    { id: "trust", title: "settings:trust.label", icon: ShieldCheck, order: 60, component: TrustPanel },
    { id: "about", title: "settings:about.label", icon: Info, order: 1000, component: AboutPanel },
  ],
});
