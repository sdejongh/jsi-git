import { isFeatureShown } from "./frozen";
import type {
  AnyDropAction,
  BackgroundContribution,
  BannerContribution,
  CommandContribution,
  DecorationContribution,
  DetailTabContribution,
  ErrorFixContribution,
  FeatureManifest,
  MenuContribution,
  OperationBannerContribution,
  SettingsPanelContribution,
  ShortcutNote,
  SlotContribution,
  SlotName,
  TargetType,
  ViewContribution,
} from "./types";

/** Every contribution, merged and sorted. Rebuilt only when the frozen tools are shown or hidden. */
export interface Registry {
  views: ViewContribution[];
  commands: CommandContribution[];
  shortcutNotes: ShortcutNote[];
  menus: Partial<Record<TargetType, MenuContribution[]>>;
  detailTabs: Partial<Record<TargetType, DetailTabContribution[]>>;
  decorations: Partial<Record<TargetType, DecorationContribution[]>>;
  dropActions: AnyDropAction[];
  settings: SettingsPanelContribution[];
  banners: BannerContribution[];
  operationBanners: OperationBannerContribution[];
  errorFixes: ErrorFixContribution[];
  slots: Partial<Record<SlotName, SlotContribution[]>>;
  background: BackgroundContribution[];
}

const byOrder = (a: { order?: number }, b: { order?: number }) => (a.order ?? 100) - (b.order ?? 100);

const menuGroups = ["open", "edit", "git", "copy", "danger"];

function mergeByTarget<C extends { order?: number }, K extends string = TargetType>(
  maps: (Partial<Record<K, unknown[]>> | undefined)[],
  compare: (a: C, b: C) => number = byOrder,
): Partial<Record<K, C[]>> {
  const merged: Partial<Record<K, C[]>> = {};
  for (const map of maps) {
    for (const [target, items] of Object.entries(map ?? {}) as [K, C[]][]) {
      merged[target] = [...(merged[target] ?? []), ...items].sort(compare);
    }
  }
  return merged;
}

export function buildRegistry(features: readonly FeatureManifest[]): Registry {
  // A stable starting order, whatever the order in which the files were loaded.
  // The shell comes first: fetch, pull and push head the palette.
  const rank = (feature: FeatureManifest) => (feature.id === "shell" ? 0 : 1);
  // A frozen feature contributes nothing at all while it is hidden.
  const sorted = features
    .filter((feature) => isFeatureShown(feature.id))
    .sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
  return {
    views: sorted.flatMap((f) => f.views ?? []).sort(byOrder),
    commands: sorted.flatMap((f) => f.commands ?? []),
    shortcutNotes: sorted.flatMap((f) => f.shortcutNotes ?? []),
    menus: mergeByTarget<MenuContribution>(
      sorted.map((f) => f.menus),
      (a, b) => menuGroups.indexOf(a.group) - menuGroups.indexOf(b.group) || byOrder(a, b),
    ),
    detailTabs: mergeByTarget<DetailTabContribution>(sorted.map((f) => f.detailTabs)),
    decorations: mergeByTarget<DecorationContribution>(sorted.map((f) => f.decorations)),
    dropActions: sorted.flatMap((f) => f.dropActions ?? []).sort(byOrder),
    settings: sorted.flatMap((f) => f.settings ?? []).sort(byOrder),
    banners: sorted.flatMap((f) => f.banners ?? []).sort(byOrder),
    operationBanners: sorted.flatMap((f) => f.operationBanners ?? []),
    errorFixes: sorted.flatMap((f) => f.errorFixes ?? []),
    slots: mergeByTarget<SlotContribution, SlotName>(sorted.map((f) => f.slots)),
    background: sorted.flatMap((f) => f.background ?? []),
  };
}

/** Problems that would make one contribution hide another. Checked by a test on the real features. */
export function findConflicts(features: readonly FeatureManifest[]): string[] {
  const problems: string[] = [];
  const seen = new Map<string, string>();
  const claim = (kind: string, id: string, owner: string) => {
    const key = `${kind} "${id}"`;
    const other = seen.get(key);
    if (other) problems.push(`${key} is declared by both ${other} and ${owner}`);
    else seen.set(key, owner);
  };
  for (const feature of features) {
    claim("feature", feature.id, feature.id);
    for (const view of feature.views ?? []) {
      claim("view", view.id, feature.id);
      if (view.shortcut) claim("shortcut", view.shortcut, `${feature.id} (view ${view.id})`);
    }
    for (const command of feature.commands ?? []) {
      claim("command", command.id, feature.id);
      if (!command.shortcut) continue;
      const view = command.scope === "repo" && command.view ? ` in ${command.view}` : "";
      claim("shortcut", command.shortcut + view, `${feature.id} (${command.id})`);
    }
    for (const panel of feature.settings ?? []) claim("settings panel", panel.id, feature.id);
    for (const action of feature.dropActions ?? []) claim("drop action", action.id, feature.id);
    for (const [target, items] of Object.entries(feature.menus ?? {})) {
      for (const item of items) claim(`${target} menu entry`, item.id, feature.id);
    }
    for (const [target, items] of Object.entries(feature.detailTabs ?? {})) {
      for (const item of items) claim(`${target} detail tab`, item.id, feature.id);
    }
  }
  return problems;
}

const modules = import.meta.glob<{ default: FeatureManifest }>("/src/features/*/feature.tsx");

/** Loads every manifest. A feature that fails to load is reported and left out; the others still work. */
export async function loadFeatures(): Promise<{ features: FeatureManifest[]; failures: string[] }> {
  const features: FeatureManifest[] = [];
  const failures: string[] = [];
  await Promise.all(
    Object.entries(modules).map(async ([path, load]) => {
      try {
        features.push((await load()).default);
      } catch (error) {
        console.error(`Feature not loaded: ${path}`, error);
        failures.push(path.split("/").at(-2) ?? path);
      }
    }),
  );
  return { features, failures };
}

let current: Registry = buildRegistry([]);

export function setRegistry(registry: Registry): void {
  current = registry;
}

/** The contributions of all features. Available from the first render on. */
export function getRegistry(): Registry {
  return current;
}
