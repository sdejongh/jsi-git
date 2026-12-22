import type { InterfaceSettings } from "@/bindings/InterfaceSettings";
import type { Settings } from "@/bindings/Settings";
import { call } from "./client";

/** What to change: any part of any section. */
export type SettingsPatch = { [Section in keyof Settings]?: Partial<Settings[Section]> };

export const getSettings = () => call<Settings>("settings_get");
export const updateSettings = (patch: SettingsPatch) => call<Settings>("settings_update", { patch });

export type { InterfaceSettings, Settings };
