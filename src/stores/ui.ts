import { create } from "zustand";

interface UiState {
  paletteOpen: boolean;
  /** Text the palette starts with. */
  paletteQuery: string;
  /** Id of the open settings panel, or null when settings are closed. */
  settingsPanel: string | null;
  cheatSheetOpen: boolean;
  activityOpen: boolean;
  openPalette: (query?: string) => void;
  openSettings: (panel?: string) => void;
  set: (
    values: Partial<Pick<UiState, "paletteOpen" | "settingsPanel" | "cheatSheetOpen" | "activityOpen">>,
  ) => void;
}

/** Which parts of the shell are open. */
export const useUi = create<UiState>((set) => ({
  paletteOpen: false,
  paletteQuery: "",
  settingsPanel: null,
  cheatSheetOpen: false,
  activityOpen: false,
  openPalette: (query = "") => set({ paletteOpen: true, paletteQuery: query }),
  openSettings: (panel = "appearance") => set({ settingsPanel: panel }),
  set,
}));
