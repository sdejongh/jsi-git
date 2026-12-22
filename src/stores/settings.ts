import { useSyncExternalStore } from "react";
import { create } from "zustand";
import type { WhitespaceMode } from "@/bindings/WhitespaceMode";
import { normalizeError } from "@/ipc/errors";
import { subscribe } from "@/ipc/events";
import {
  getSettings,
  type InterfaceSettings,
  type Settings,
  type SettingsPatch,
  updateSettings,
} from "@/ipc/settings";
import { createWriter } from "./writer";

export const modes = ["guided", "compact", "visual"] as const;
export type Mode = InterfaceSettings["mode"];
export type Theme = InterfaceSettings["theme"];
export type LanguageSetting = InterfaceSettings["language"];

export type ImageComparison = "sideBySide" | "swipe" | "onion" | "difference";

/** How differences are shown, everywhere in the application. Saved among the preferences of the views. */
export interface DiffPreferences {
  view: "unified" | "split";
  /** Long lines continue on the next one, instead of scrolling sideways. */
  wrap: boolean;
  /** Marks spaces, tabs and line endings. */
  showWhitespace: boolean;
  syntaxColours: boolean;
  tabSize: 2 | 4 | 8;
  /** Which changes of spaces git leaves out. Lines can only be staged one by one with "show". */
  whitespace: WhitespaceMode;
  imageComparison: ImageComparison;
}

export const defaultDiffPreferences: DiffPreferences = {
  view: "unified",
  wrap: true,
  showWhitespace: false,
  syntaxColours: true,
  tabSize: 4,
  whitespace: "show",
  imageComparison: "sideBySide",
};

interface SettingsState extends InterfaceSettings, Omit<Settings, "interface"> {
  /** Changes the interface at once, then saves. */
  set: (values: Partial<InterfaceSettings>) => void;
  /** Changes the other sections, once the backend accepted the values. */
  update: (patch: Omit<SettingsPatch, "interface">) => Promise<void>;
  diff: DiffPreferences;
  setDiff: (values: Partial<DiffPreferences>) => void;
  dismissTip: (id: string) => void;
  toggleSidebar: () => void;
  toggleSection: (id: string) => void;
}

/** What the interface shows until the settings are read. Nothing is rendered before that. */
const initial: Settings = {
  interface: {
    mode: "guided",
    theme: "system",
    language: "system",
    reduceMotion: false,
    onboarded: true,
    sidebarCollapsed: { guided: false, compact: false, visual: true },
    dismissedTips: [],
    collapsedSections: [],
    views: {},
  },
  fetch: { automatic: true, intervalMinutes: 10, prune: false, refreshSeconds: 60 },
  confirmations: {
    forcePush: true,
    deleteRemoteBranch: true,
    discardChanges: false,
    hardReset: false,
    deleteBranch: false,
    dropStash: false,
  },
  tools: { gitPath: null, editor: null, terminal: null, diffTool: null, mergeTool: null },
};

const flat = ({ interface: shown, ...rest }: Settings) => ({
  ...shown,
  ...rest,
  // A preference added since the last run is missing from what was saved: keep its default.
  diff: { ...defaultDiffPreferences, ...(shown.views.diff as Partial<DiffPreferences> | undefined) },
});

/** The settings of the backend, saved in its configuration folder. */
export const useSettings = create<SettingsState>()((set, get) => {
  const toggled = (list: string[], id: string) =>
    list.includes(id) ? list.filter((item) => item !== id) : [...list, id];
  const change = (values: Partial<InterfaceSettings>) => {
    set(values);
    void writer.write(() => updateSettings({ interface: values }));
  };
  return {
    ...flat(initial),
    set: change,
    update: async (patch) => set(flat(await updateSettings(patch))),
    setDiff: (values) => {
      const diff = { ...get().diff, ...values };
      set({ diff });
      change({ views: { ...get().views, diff } });
    },
    dismissTip: (id) => change({ dismissedTips: [...new Set([...get().dismissedTips, id])] }),
    toggleSidebar: () => {
      const { mode, sidebarCollapsed } = get();
      change({ sidebarCollapsed: { ...sidebarCollapsed, [mode]: !sidebarCollapsed[mode] } });
    },
    toggleSection: (id) => change({ collapsedSections: toggled(get().collapsedSections, id) }),
  };
});

const writer = createWriter(async () => {
  const settings = await getSettings();
  if (!writer.isBusy()) useSettings.setState(flat(settings));
});

/** Reads the settings, and follows the changes made elsewhere. Called once, before rendering. */
export async function loadSettings(): Promise<void> {
  subscribe("settings:changed", (settings) => {
    if (!writer.isBusy()) useSettings.setState(flat(settings));
  });
  try {
    useSettings.setState(flat(await getSettings()));
  } catch (error) {
    // The defaults are usable.
    console.error(normalizeError(error).message);
  }
}

/** A preference that only one view understands, saved under its own name. */
export function useViewPreference<T>(name: string, initial: T): [T, (value: T) => void] {
  const value = useSettings((state) => state.views[name]) as T | undefined;
  return [
    value ?? initial,
    (next) => {
      const { views, set } = useSettings.getState();
      set({ views: { ...views, [name]: next } });
    },
  ];
}

/** Pixel heights for virtualised lists. Must match --row-h in tokens.css (checked by a test). */
export const rowHeights: Record<Mode, number> = { guided: 44, compact: 26, visual: 34 };

export function useDensity(): { row: number } {
  return { row: rowHeights[useSettings((state) => state.mode)] };
}

const darkQuery =
  typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;

function subscribeToSystemTheme(onChange: () => void) {
  darkQuery?.addEventListener("change", onChange);
  return () => darkQuery?.removeEventListener("change", onChange);
}

/** The theme on screen, with "system" resolved. */
export function useResolvedTheme(): "light" | "dark" {
  const theme = useSettings((state) => state.theme);
  const systemDark = useSyncExternalStore(subscribeToSystemTheme, () => darkQuery?.matches ?? false);
  if (theme !== "system") return theme;
  return systemDark ? "dark" : "light";
}

function applyAppearance() {
  const { mode, theme, reduceMotion } = useSettings.getState();
  const root = document.documentElement;
  root.dataset.mode = mode;
  root.dataset.theme = theme === "system" ? (darkQuery?.matches ? "dark" : "light") : theme;
  root.dataset.motion = reduceMotion ? "reduced" : "full";
}

/** Keeps the attributes that switch the design tokens on the root element. Called once, before rendering. */
export function startAppearance(): void {
  applyAppearance();
  useSettings.subscribe(applyAppearance);
  darkQuery?.addEventListener("change", applyAppearance);
}
