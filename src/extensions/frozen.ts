import { createPreferences, useSettings } from "@/stores/settings";

/**
 * Scope freeze (maintainer, 2026-12-23): rarely used tools are hidden, not removed, so that verification
 * concentrates on daily git. Their code and tests stay. To bring one back, check it in the real
 * application, then delete its id from this list and update its row in docs/FEATURES.md.
 */
export const frozenFeatures: readonly string[] = [
  "bundles",
  "ci",
  "internals",
  "interop",
  "issues",
  "notes",
  "releases",
  "sparse",
];

/** The setting that shows them again, saved with the preferences of the views. Also in e2e/app.ts. */
export const frozenPreference = createPreferences("frozenTools", { shown: false });

/** Whether they are shown, for a component: it renders again only when the answer changes. */
export const useFrozenShown = (): boolean => useSettings(() => frozenPreference.get().shown);

/** False for a frozen feature, unless the user asked to see the tools still being checked. */
export const isFeatureShown = (id: string): boolean =>
  !frozenFeatures.includes(id) || frozenPreference.get().shown;
