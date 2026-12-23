import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { describe, expect, it } from "vitest";
import { allViews } from "@/app/nav/views";
import { useUi } from "@/stores/ui";
import { prepare, renderApp, renderInApp } from "@/test/app";
import { hasCommand } from "./actions";
import { frozenFeatures, frozenPreference } from "./frozen";
import { getRegistry, loadFeatures } from "./registry";
import type { FeatureManifest } from "./types";

/** Everything a manifest hands to the registry, one object per contribution. */
function contributions(feature: FeatureManifest): unknown[] {
  const { id: _, menus, detailTabs, decorations, slots, ...lists } = feature;
  const byPlace = [menus, detailTabs, decorations, slots].flatMap((map) => Object.values(map ?? {}));
  return [...Object.values(lists), ...byPlace].flat();
}

function registered(): Set<unknown> {
  const { menus, detailTabs, decorations, slots, ...lists } = getRegistry();
  const byPlace = [menus, detailTabs, decorations, slots].flatMap((map) => Object.values(map));
  return new Set([...Object.values(lists), ...byPlace].flat());
}

async function frozenManifests() {
  const { features } = await loadFeatures();
  return features.filter((feature) => frozenFeatures.includes(feature.id));
}

describe("frozen tools", () => {
  it("name features that exist", async () => {
    await prepare();
    const ids = (await frozenManifests()).map((feature) => feature.id);
    expect(ids.sort()).toEqual([...frozenFeatures].sort());
  });

  it("contribute nothing by default", async () => {
    await prepare({ frozenTools: false });
    const all = registered();
    for (const feature of await frozenManifests()) {
      const found = contributions(feature).filter((item) => all.has(item));
      expect(found, feature.id).toEqual([]);
    }
    const views = allViews().map((view) => view.id);
    expect(views.filter((id) => frozenFeatures.includes(id))).toEqual([]);
    expect(views).toContain("pulls");
    expect(hasCommand("pulls.create")).toBe(true);
  });

  it("all come back when asked for", async () => {
    await prepare({ frozenTools: false });
    act(() => frozenPreference.set({ shown: true }));
    const all = registered();
    for (const feature of await frozenManifests()) {
      const missing = contributions(feature).filter((item) => !all.has(item));
      expect(missing, feature.id).toEqual([]);
    }
  });

  it("are shown and hidden from the settings, without a restart", async () => {
    const user = userEvent.setup();
    await renderApp({ frozenTools: false });
    await screen.findAllByRole("button", { name: /Pull requests/ });
    expect(screen.queryByRole("button", { name: "Issues" })).not.toBeInTheDocument();

    act(() => useUi.getState().openSettings("appearance"));
    const toggle = await screen.findByRole("switch", { name: "Show the tools still being checked" });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    expect(toggle).toBeChecked();
    expect(hasCommand("notes.open")).toBe(true);
    // The dialog is modal: the page behind it is out of the accessibility tree.
    await waitFor(() =>
      expect(screen.queryAllByRole("button", { name: "Issues", hidden: true })).not.toHaveLength(0),
    );

    act(() => useUi.getState().set({ settingsPanel: null }));
    act(() => useUi.getState().openPalette());
    expect(await screen.findByRole("option", { name: /Bundles/ })).toBeInTheDocument();
    act(() => useUi.getState().set({ paletteOpen: false }));

    act(() => useUi.getState().openSettings("appearance"));
    await user.click(await screen.findByRole("switch", { name: "Show the tools still being checked" }));
    expect(hasCommand("notes.open")).toBe(false);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Issues", hidden: true })).not.toBeInTheDocument(),
    );
    act(() => useUi.getState().set({ settingsPanel: null }));
    act(() => useUi.getState().openPalette());
    expect(await screen.findByRole("option", { name: /Pull requests/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /Bundles/ })).not.toBeInTheDocument();
  });

  it("leave the warning of a shallow clone without a button that leads nowhere", async () => {
    await renderApp({ frozenTools: false, tabs: ["repo-3"] });
    expect(await screen.findByText(/ask for the whole history/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Get them" })).not.toBeInTheDocument();
  });

  it("keep the button of that warning when they are shown", async () => {
    await renderApp({ tabs: ["repo-3"] });
    expect(await screen.findByRole("button", { name: "Get them" })).toBeInTheDocument();
  });

  it("are not promised by the text about accounts", async () => {
    const { default: AccountsPanel } = await import("@/features/forge/AccountsPanel");
    await renderInApp(<AccountsPanel />, { frozenTools: false });
    expect(await screen.findByText(/pull requests and their checks/)).toBeInTheDocument();
    expect(screen.queryByText(/issues/)).not.toBeInTheDocument();
  });
});
