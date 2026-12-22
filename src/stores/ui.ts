import { create } from "zustand";

interface UiState {
  paletteOpen: boolean;
  /** Text the palette starts with. */
  paletteQuery: string;
  /** Id of the open settings panel, or null when settings are closed. */
  settingsPanel: string | null;
  cheatSheetOpen: boolean;
  activityOpen: boolean;
  /** Id of the tab shown in the activity panel. */
  activityTab: string;
  /** Opens the activity panel on what the operations did. */
  showOperations: () => void;
  openPalette: (query?: string) => void;
  openSettings: (panel?: string) => void;
  set: (
    values: Partial<
      Pick<UiState, "paletteOpen" | "settingsPanel" | "cheatSheetOpen" | "activityOpen" | "activityTab">
    >,
  ) => void;
}

/** Which parts of the shell are open. */
export const useUi = create<UiState>((set) => ({
  paletteOpen: false,
  paletteQuery: "",
  settingsPanel: null,
  cheatSheetOpen: false,
  activityOpen: false,
  activityTab: "operations",
  openPalette: (query = "") => set({ paletteOpen: true, paletteQuery: query }),
  showOperations: () => set({ activityOpen: true, activityTab: "operations" }),
  openSettings: (panel = "appearance") => set({ settingsPanel: panel }),
  set,
}));
