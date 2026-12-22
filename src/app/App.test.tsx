import { readFileSync } from "node:fs";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { modes, rowHeights, useSettings } from "@/stores/settings";
import { useWorkspace } from "@/stores/workspace";
import { renderApp } from "@/test/app";

describe("shell", () => {
  it("leads with the next useful action in Guided mode", async () => {
    await renderApp({ tabs: ["repo-1"] });
    expect(await screen.findByRole("button", { name: "Pull 3 commits" })).toBeInTheDocument();
    act(() => useWorkspace.getState().openTab("repo-2"));
    expect(await screen.findByRole("button", { name: "Resolve 2 conflicts" })).toBeInTheDocument();
    act(() => useWorkspace.getState().openTab("repo-7"));
    expect(await screen.findByRole("button", { name: "Publish" })).toBeInTheDocument();
  });

  it("starts on the view of the mode", async () => {
    const { unmount } = await renderApp({ mode: "guided" });
    expect(await screen.findByRole("tree", { name: "Changes" })).toBeInTheDocument();
    expect(screen.queryByRole("listbox", { name: "History" })).not.toBeInTheDocument();
    unmount();
    await renderApp({ mode: "compact" });
    expect(await screen.findByRole("tree", { name: "Changes" })).toBeInTheDocument();
    expect(await screen.findByRole("listbox", { name: "History" })).toBeInTheDocument();
  });

  it("opens the detail in a drawer in Visual mode, and closes it with Escape", async () => {
    await renderApp({ mode: "visual" });
    const [first] = await screen.findAllByRole("option");
    await userEvent.click(first as HTMLElement);
    expect(await screen.findByRole("button", { name: "Close panel" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Close panel" })).not.toBeInTheDocument(),
    );
  });

  it("switches mode and language from the palette", async () => {
    await renderApp();
    await screen.findByRole("tree", { name: "Changes" });
    await userEvent.keyboard("{Control>}k{/Control}");
    await userEvent.type(await screen.findByRole("combobox"), "compact mode{Enter}");
    await waitFor(() => expect(document.documentElement.dataset.mode).toBe("compact"));
    act(() => useSettings.getState().set({ language: "fr" }));
    expect(await screen.findByRole("tree", { name: "Modifications" })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe("fr");
  });

  it("closes, reopens and cycles tabs", async () => {
    await renderApp({ tabs: ["repo-1", "repo-3"] });
    const tabs = () => within(screen.getByRole("tablist", { name: "Open repositories" })).getAllByRole("tab");
    expect(tabs()).toHaveLength(2);
    await userEvent.keyboard("{Control>}w{/Control}");
    expect(tabs().map((tab) => tab.textContent)).toEqual(["harbor-infra"]);
    await userEvent.keyboard("{Control>}{Shift>}T{/Shift}{/Control}");
    expect(tabs()).toHaveLength(2);
    expect(useWorkspace.getState().activeTab).toBe("repo-1");
    await userEvent.keyboard("{Control>}{Tab}{/Control}");
    expect(useWorkspace.getState().activeTab).toBe("repo-3");
  });

  it("shows every shortcut in the cheat sheet", async () => {
    await renderApp();
    await userEvent.keyboard("?");
    const sheet = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    expect(sheet).toHaveTextContent("Command palette");
    expect(sheet).toHaveTextContent("Ctrl+K");
    expect(sheet).toHaveTextContent("Open folder");
  });

  it("offers the first-run screen until it is completed", async () => {
    await renderApp();
    act(() => useSettings.setState({ onboarded: false }));
    expect(await screen.findByRole("heading", { name: "Welcome to JSI Git" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Continue with my repositories" }));
    expect(await screen.findByRole("tree", { name: "Changes" })).toBeInTheDocument();
  });

  it("explains a missing folder instead of showing empty views", async () => {
    await renderApp({ tabs: ["repo-9"] });
    expect(await screen.findByText("recettes can’t be found")).toBeInTheDocument();
  });
});

it("uses the same row heights in the lists and in the styles", () => {
  const css = readFileSync("src/styles/tokens.css", "utf8");
  for (const mode of modes) {
    const block = css.slice(css.indexOf(`[data-mode="${mode}"] {`));
    expect(Number(/--row-h: (\d+)px/.exec(block)?.[1])).toBe(rowHeights[mode]);
  }
});
