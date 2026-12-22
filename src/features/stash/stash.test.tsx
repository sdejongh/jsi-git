import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { listStashes } from "@/ipc/branch";
import { mockRepo, overrideMock } from "@/ipc/mock";
import type { StashEntry } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { renderApp, renderInApp } from "@/test/app";
import { spyOn } from "@/test/spy";
import { apply, applyFiles, clear, drop, openCreate, rename } from "./actions";
import { mockHandlers } from "./mock";
import { type StashedFile, sourcesOf, titleOf } from "./model";

const repoId = "repo-1";
const names = () => mockRepo(repoId).stashes.map((stash) => titleOf(stash).text);
const at = async (index: number) => (await listStashes(repoId))[index] as StashEntry;
const file = (path: string, source: string, change: "modified" | "deleted" = "modified") =>
  ({ file: { path, change }, source, part: "tracked", from: "base" }) as unknown as StashedFile;

describe("the title of a stash", () => {
  it("leaves out what the list shows elsewhere", () => {
    expect(titleOf({ message: "On main: fix: a colon" })).toEqual({
      text: "fix: a colon",
      isAutomatic: false,
    });
    expect(titleOf({ message: "WIP on main: 1a2b3c4 last commit" })).toEqual({
      text: "last commit",
      isAutomatic: true,
    });
    expect(titleOf({ message: "On (no branch): detached" }).text).toBe("detached");
    expect(titleOf({ message: "made by a tool" }).text).toBe("made by a tool");
  });
});

describe("deleting stashes", () => {
  it("can be undone, so does not ask", async () => {
    await renderInApp(null);
    const before = names();
    await act(async () => drop(repoId, await at(0)));
    expect(names()).toEqual(before.slice(1));
    await userEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(names()).toEqual(before));
  });

  it("asks when the settings say so", async () => {
    await renderInApp(null);
    const { confirmations } = useSettings.getState();
    act(() => useSettings.setState({ confirmations: { ...confirmations, dropStash: true } }));
    const before = names();
    const clearing = clear(repoId);
    const dialog = await screen.findByRole("alertdialog", { name: `Delete ${before.length} stashes?` });
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await clearing;
    expect(names()).toEqual(before);
  });
});

describe("applying a stash", () => {
  it("does nothing over changed files, then sets them aside if asked", async () => {
    await renderInApp(null);
    const count = names().length;
    const files = mockRepo(repoId).files.map((item) => item.path);
    const applying = apply(repoId, await at(0));
    const dialog = await screen.findByRole("dialog", { name: "Some files are in the way" });
    expect(mockRepo(repoId).files.map((item) => item.path)).toEqual(files);
    await userEvent.click(within(dialog).getByRole("button", { name: /in another stash/ }));
    await applying;
    // The one that was applied is no longer the first: it was found again by its id.
    expect(names()).toHaveLength(count + 1);
    expect(names()[0]).toBe("Changes that were in the way");
    expect(await screen.findByText("The changes are back, and the stash is kept")).toBeInTheDocument();
  });

  it("takes chosen files from the commit that has them, without the deleted ones", async () => {
    const files = [file("a b", "one"), file("new\nline", "two"), file("gone", "one", "deleted")];
    expect([...sourcesOf(files, new Set(["a b", "new\nline", "gone"]))]).toEqual([
      ["one", ["a b"]],
      ["two", ["new\nline"]],
    ]);
    await renderInApp(null);
    const calls = spyOn(mockHandlers, "restore_paths");
    await act(() => applyFiles(repoId, files, new Set(["a b"])));
    expect(calls).toHaveBeenCalledTimes(1);
    expect(calls.mock.calls[0]?.[0]).toMatchObject({
      paths: ["a b"],
      options: { source: "one", worktree: true },
    });
    expect(await screen.findByRole("button", { name: "Undo" })).toBeInTheDocument();
  });
});

describe("creating and renaming", () => {
  it("puts chosen files aside, new ones included", async () => {
    await renderInApp(null);
    const calls = spyOn(mockHandlers, "stash_push");
    act(() => void openCreate(repoId, ["docs/limits.md"]));
    const dialog = await screen.findByRole("dialog", { name: "Put changes aside" });
    await userEvent.type(within(dialog).getByLabelText(/Title/), "limits");
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Put aside" })).toBeEnabled());
    await userEvent.click(within(dialog).getByRole("button", { name: "Put aside" }));
    expect(await screen.findByText("Your changes are in a stash")).toBeInTheDocument();
    expect(calls.mock.calls[0]?.[0].options).toEqual({
      message: "limits",
      paths: ["docs/limits.md"],
      includeUntracked: true,
    });
    expect(names()[0]).toBe("limits");
  });

  it("says when there was nothing", async () => {
    await renderInApp(null);
    const restore = overrideMock("stash_push", () => null);
    act(() => void openCreate(repoId));
    await waitFor(() => expect(screen.getByRole("button", { name: "Put aside" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Put aside" }));
    expect(await screen.findByText("There was nothing to put aside")).toBeInTheDocument();
    restore();
  });

  it("says that a renamed stash moves to the top", async () => {
    await renderInApp(null);
    await act(async () => rename(repoId, await at(1), "certificates"));
    expect(names()[0]).toBe("certificates");
    expect(await screen.findByText("Stash renamed, now at the top of the list")).toBeInTheDocument();
  });
});

describe("the list", { timeout: 30_000 }, () => {
  it("deletes with the keyboard", async () => {
    await renderApp({ tabs: [repoId], viewId: "stashes" });
    const before = names();
    const list = await screen.findByRole("listbox", { name: "Stashes" });
    await within(list).findAllByRole("option");
    list.focus();
    await userEvent.keyboard("{Home}{Delete}");
    await waitFor(() => expect(names()).toEqual(before.slice(1)));
  });
});
