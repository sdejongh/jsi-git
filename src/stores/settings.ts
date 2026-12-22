import { useSyncExternalStore } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { WhitespaceMode } from "@/bindings/WhitespaceMode";

export const modes = ["guided", "compact", "visual"] as const;
export type Mode = (typeof modes)[number];
export type Theme = "light" | "dark" | "system";
export type LanguageSetting = "system" | "en" | "fr";

export type ImageComparison = "sideBySide" | "swipe" | "onion" | "difference";

/** How differences are shown, everywhere in the application. */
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

interface SettingsState {
  mode: Mode;
  theme: Theme;
  language: LanguageSetting;
  reduceMotion: boolean;
  /** The sidebar shown as a column of tiles, remembered for each mode. */
  sidebarCollapsed: Record<Mode, boolean>;
  dismissedTips: string[];
  /** The first-run screen has been completed or skipped. */
  onboarded: boolean;
  diff: DiffPreferences;
  set: (values: Partial<Omit<SettingsState, "set" | "setDiff" | "dismissTip" | "toggleSidebar">>) => void;
  setDiff: (values: Partial<DiffPreferences>) => void;
  dismissTip: (id: string) => void;
  toggleSidebar: () => void;
}

/** Interface preferences, kept in local storage because they only concern this window. */
export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      mode: "guided",
      theme: "system",
      language: "system",
      reduceMotion: false,
      sidebarCollapsed: { guided: false, compact: false, visual: true },
      dismissedTips: [],
      onboarded: false,
      diff: defaultDiffPreferences,
      set,
      setDiff: (values) => set((state) => ({ diff: { ...state.diff, ...values } })),
      dismissTip: (id) => set((state) => ({ dismissedTips: [...new Set([...state.dismissedTips, id])] })),
      toggleSidebar: () =>
        set(({ mode, sidebarCollapsed }) => ({
          sidebarCollapsed: { ...sidebarCollapsed, [mode]: !sidebarCollapsed[mode] },
        })),
    }),
    {
      name: "settings",
      version: 1,
      // A preference added since the last run is missing from what was stored: keep its default.
      merge: (stored, current) => {
        const saved = (stored ?? {}) as Partial<SettingsState>;
        return { ...current, ...saved, diff: { ...current.diff, ...saved.diff } };
      },
    },
  ),
);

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
