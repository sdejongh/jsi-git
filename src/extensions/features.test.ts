import i18n from "i18next";
import { beforeAll, describe, expect, it } from "vitest";
import { allViews } from "@/app/nav/views";
import { shellFeature } from "@/app/shellFeature";
import { prepare } from "@/test/app";
import { findConflicts, loadFeatures } from "./registry";
import type { FeatureManifest } from "./types";

/** Checks every feature of the project, so a mistake in one shows up here and not as a missing button. */
describe("features", () => {
  let features: FeatureManifest[] = [];
  let failures: string[] = [];

  beforeAll(async () => {
    await prepare();
    ({ features, failures } = await loadFeatures());
  });

  it("load without error", () => {
    expect(failures).toEqual([]);
    expect(features.length).toBeGreaterThan(0);
  });

  it("do not declare the same id or shortcut twice", () => {
    expect(findConflicts([shellFeature, ...features])).toEqual([]);
  });

  it("do not take the shortcut of a view", () => {
    const viewShortcuts = new Map(
      allViews().flatMap((v) => (v.shortcut ? [[v.shortcut, v.id] as const] : [])),
    );
    const taken = [shellFeature, ...features].flatMap((feature) =>
      (feature.commands ?? [])
        .filter((command) => command.shortcut && viewShortcuts.has(command.shortcut))
        .map((command) => `${command.id} uses ${command.shortcut}`),
    );
    expect(taken).toEqual([]);
  });

  it("have a text for every title", () => {
    const titles = [shellFeature, ...features].flatMap((feature) => [
      ...(feature.commands ?? []).map((item) => item.title),
      ...(feature.settings ?? []).map((item) => item.title),
      ...(feature.dropActions ?? []).map((item) => item.title),
      ...(feature.shortcutNotes ?? []).map((item) => item.title),
      ...(feature.errorFixes ?? []).map((item) => item.title),
      ...Object.values(feature.detailTabs ?? {}).flatMap((items) => items.map((item) => item.title)),
      ...Object.values(feature.menus ?? {}).flatMap((items) =>
        items.flatMap((item) => (typeof item.title === "string" ? [item.title] : [])),
      ),
    ]);
    const views = allViews().flatMap((view) => [view.title, ...(view.description ? [view.description] : [])]);
    expect([...titles, ...views].filter((key) => !i18n.exists(key, { count: 1 }))).toEqual([]);
  });
});
