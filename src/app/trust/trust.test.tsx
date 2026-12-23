import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { openFolder } from "@/extensions/openFolder";
import { getRepositories } from "@/ipc/repo";
import { useUi } from "@/stores/ui";
import { useWorkspace } from "@/stores/workspace";
import { renderApp } from "@/test/app";

const known = () => getRepositories().find(({ name }) => name === "contest-entry");
const open = () => act(() => useWorkspace.getState().openTab(known()?.id as string));

describe("a repository that is not trusted yet", () => {
  it.each(["guided", "compact", "visual"] as const)("asks before it opens, in %s mode", async (mode) => {
    await renderApp({ mode });
    await open();
    const dialog = await screen.findByRole("alertdialog", { name: "Do you trust contest-entry?" });
    expect(within(dialog).getByText("/home/robin/downloads/contest-entry")).toBeInTheDocument();
    expect(await within(dialog).findByText("post-checkout")).toBeInTheDocument();
    expect(within(dialog).getByText("in vendor/parser")).toBeInTheDocument();
    expect(within(dialog).getByText("core.fsmonitor")).toBeInTheDocument();
    expect(within(dialog).getByText("./tools/watch.sh --quiet")).toBeInTheDocument();
    expect(within(dialog).getByText(/Its settings include other files/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Switch branch/, hidden: true })).not.toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole("button", { name: "Trust and open" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    await waitFor(() => expect(known()).toMatchObject({ trusted: true, loaded: true }));
    expect(useWorkspace.getState().activeTab).toBe(known()?.id);
    // Never again.
    act(() => useWorkspace.getState().closeTab(known()?.id as string));
    await open();
    await waitFor(() => expect(useWorkspace.getState().activeTab).toBe(known()?.id));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("stays in the list without its state when it is refused", async () => {
    await renderApp({ language: "fr" });
    await open();
    await screen.findByRole("alertdialog", { name: /Faites-vous confiance à contest-entry/ });
    await userEvent.click(screen.getByRole("button", { name: "Ne pas ouvrir" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(useWorkspace.getState().tabs).toEqual(["repo-1"]);
    expect(known()).toMatchObject({ trusted: false, loaded: false, error: null });
    expect(screen.getByRole("button", { name: /contest-entry/ })).toHaveTextContent("Pas encore approuvé");
  });

  it("is asked for when its folder is opened", async () => {
    await renderApp();
    await act(() => openFolder("/home/robin/downloads/other"));
    await screen.findByRole("alertdialog", { name: "Do you trust other?" });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(useWorkspace.getState().tabs).toEqual(["repo-1"]));
  });

  it("can be so again, from the settings", async () => {
    await renderApp({ tabs: ["repo-1", "repo-2"] });
    act(() => useUi.getState().openSettings("trust"));
    const path = "/home/robin/work/harbor-api";
    await userEvent.click(await screen.findByRole("button", { name: `Stop trusting ${path}` }));
    expect(await screen.findByText("This folder is no longer trusted")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: `Stop trusting ${path}` })).not.toBeInTheDocument();
    expect(useWorkspace.getState().tabs).toEqual(["repo-2"]);
    expect(getRepositories()[0]).toMatchObject({ trusted: false, loaded: false });
  });
});
