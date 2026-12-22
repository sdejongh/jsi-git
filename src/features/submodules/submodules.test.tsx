import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Submodule } from "@/bindings/Submodule";
import { navigate } from "@/extensions";
import { listSubmodules } from "@/ipc/submodule";
import { prepare, renderApp, renderInApp } from "@/test/app";
import { spyOn } from "@/test/spy";
import { clickInToast } from "@/test/toast";
import { deinit, remove, update } from "./actions";
import { mockHandlers } from "./mock";
import { remarksOf, toNodes } from "./model";
import { rememberSource, sourceOf } from "./sources";

const some = (values: Partial<Submodule>): Submodule => ({
  path: "lib",
  name: "lib",
  url: "../lib",
  configuredUrl: "../lib",
  branch: null,
  recorded: "a",
  checkedOut: "a",
  ahead: null,
  behind: null,
  incoming: 0,
  state: "upToDate",
  hasModifiedFiles: false,
  hasUntrackedFiles: false,
  depth: 0,
  ...values,
});
const keys = (values: Partial<Submodule>) => remarksOf(some(values)).map(({ key }) => key);

describe("what is said of a submodule", () => {
  it("tells apart the ways of not being on the recorded commit", () => {
    expect(keys({})).toEqual([]);
    expect(keys({ state: "notInitialized", hasModifiedFiles: true })).toEqual(["absent"]);
    expect(keys({ state: "conflicted" })).toEqual(["conflicted"]);
    expect(keys({ state: "differentCommit", ahead: 0, behind: 2 })).toEqual(["behind"]);
    expect(keys({ state: "differentCommit", ahead: 1, behind: 0 })).toEqual(["ahead"]);
    expect(keys({ state: "differentCommit", ahead: 1, behind: 2 })).toEqual(["diverged"]);
    expect(keys({ state: "differentCommit" })).toEqual(["other"]);
    expect(keys({ hasUntrackedFiles: true, incoming: 3 })).toEqual(["changed", "incoming"]);
  });

  it("puts those inside another one under it", () => {
    const all = [some({ path: "lib" }), some({ path: "lib/in side", depth: 1 }), some({ path: "lib2" })];
    const [section] = toNodes(all, []);
    expect(section?.children?.map(({ key }) => key)).toEqual(["submodule:lib", "submodule:lib2"]);
    expect(section?.children?.[0]?.children?.[0]?.data).toMatchObject({ label: "in side" });
  });
});

describe("the address of a subtree", () => {
  it("is proposed again, unless there is a password in it", async () => {
    await prepare();
    const source = { prefix: "lib", repository: "https://example.org/lib.git", reference: "main" };
    rememberSource("repo-1", source);
    expect(sourceOf("repo-1", "lib")).toEqual({ repository: source.repository, reference: "main" });
    rememberSource("repo-1", { ...source, prefix: "other", repository: "https://me:secret@example.org/lib" });
    expect(sourceOf("repo-1", "other")).toBeUndefined();
  });
});

describe("emptying and removing", () => {
  const start = async () => {
    await renderInApp(null);
    const repoId = "repo-2";
    const at = async (path: string) =>
      (await listSubmodules(repoId, true)).find((item) => item.path === path) as Submodule;
    return { repoId, at };
  };

  it("lists the files that no commit has, ignored ones included", async () => {
    const { repoId, at } = await start();
    const calls = spyOn(mockHandlers, "submodule_deinit");
    const emptying = deinit(repoId, await at("vendor/charts"));
    const dialog = await screen.findByRole("alertdialog", { name: "Empty vendor/charts?" });
    expect(within(dialog).getByText("vendor/charts/src/axis.ts")).toBeInTheDocument();
    expect(within(dialog).getByText("vendor/charts/node_modules/")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await emptying;
    expect(calls).not.toHaveBeenCalled();

    const again = deinit(repoId, await at("vendor/charts"));
    await userEvent.click(await screen.findByRole("button", { name: "Empty the folder" }));
    await again;
    expect(calls.mock.calls[0]?.[0]).toMatchObject({ force: true, confirmed: true });
    expect((await at("vendor/charts")).checkedOut).toBeNull();
  });

  it("removes a clean one without asking, and undoes it", async () => {
    const { repoId, at } = await start();
    const icons = await at("vendor/icons");
    await act(() => remove(repoId, icons));
    expect(await at("vendor/icons")).toBeUndefined();
    await clickInToast("Undo");
    await waitFor(async () => expect(await at("vendor/icons")).toBeDefined());
  });

  it("does not let an update discard files silently", async () => {
    const { repoId } = await start();
    const calls = spyOn(mockHandlers, "submodule_update");
    const updating = update(repoId, ["vendor/charts"], { force: true });
    const dialog = await screen.findByRole("alertdialog", { name: "Update and lose this?" });
    expect(within(dialog).getByText("vendor/charts/src/axis.ts")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await updating;
    expect(calls).not.toHaveBeenCalled();
  });
});

describe("the list", () => {
  it("selects the one that was just added", async () => {
    await renderApp({ tabs: ["repo-2"], viewId: "submodules" });
    act(() => navigate("submodules", { key: "submodule:vendor/icons" }, "repo-2"));
    expect(await screen.findByRole("heading", { name: "vendor/icons" })).toBeInTheDocument();
    const row = await screen.findByRole("treeitem", { name: /vendor\/icons/ });
    expect(row).toHaveAttribute("aria-selected", "true");
  });

  it("explains what it is for when there is none", async () => {
    await renderApp({ viewId: "submodules" });
    expect(await screen.findByText("No other project in this one")).toBeInTheDocument();
  });
});
