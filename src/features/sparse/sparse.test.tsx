import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { SparseState } from "@/bindings/SparseState";
import { getSparseState } from "@/ipc/sparse";
import { renderApp, renderInApp } from "@/test/app";
import { spyOn } from "@/test/spy";
import { clickInToast } from "@/test/toast";
import { apply, deepenCommand, reapply } from "./actions";
import { mockHandlers } from "./mock";
import { childrenByFolder, choiceOf, currentChoice, parentsOf, readPatterns, toggle } from "./model";

const repoId = "repo-1";
const folders = ["a", "a/b", "a/b/x", "a/b/y", "a/c", "d"].map((path) => ({ path, files: 1 }));
const children = childrenByFolder(folders);
const off: SparseState = { enabled: false, cone: true, sparseIndex: false, patterns: [] };
const stateIn = (chosen: ReadonlySet<string>, path: string) => choiceOf(chosen, parentsOf(chosen), path);

describe("the choice of folders", () => {
  it("starts from everything, or from what git keeps", () => {
    expect([...currentChoice(off, folders)]).toEqual(["a", "d"]);
    expect([...currentChoice({ ...off, enabled: true, patterns: ["a/b"] }, folders)]).toEqual(["a/b"]);
    expect([...currentChoice({ ...off, enabled: true, cone: false, patterns: ["*.c"] }, folders)]).toEqual([
      "a",
      "d",
    ]);
  });

  it("keeps the neighbours of a folder taken out of a chosen one", () => {
    const next = toggle(new Set(["a", "d"]), "a/b/x", children);
    expect([...next].sort()).toEqual(["a/b/y", "a/c", "d"]);
    expect(stateIn(next, "a")).toBe("some");
    expect(stateIn(next, "a/b/x")).toBe("none");
    expect(stateIn(next, "a/c")).toBe("all");
  });

  it("replaces the folders inside one that is chosen whole", () => {
    expect([...toggle(new Set(["a/b/y", "d"]), "a", children)].sort()).toEqual(["a", "d"]);
    expect([...toggle(new Set(["d"]), "d", children)]).toEqual([]);
  });

  it("does not take a neighbour for a child", () => {
    const chosen = new Set(["lib"]);
    expect(stateIn(chosen, "lib2")).toBe("none");
    expect([...toggle(new Set(["lib2/x"]), "lib", new Map())].sort()).toEqual(["lib", "lib2/x"]);
  });

  it("keeps the spaces of a pattern", () => {
    expect(readPatterns("/*\r\n\n!/my file \n")).toEqual(["/*", "!/my file "]);
  });
});

describe("applying", () => {
  it("asks before git deletes ignored files, and can go back", async () => {
    await renderInApp(null);
    const calls = spyOn(mockHandlers, "sparse_set");
    const applying = apply(repoId, ["src"], {});
    const dialog = await screen.findByRole("alertdialog", { name: /Delete the ignored files/ });
    expect(within(dialog).getByText("mobile/ios/build/")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await applying;
    expect(calls).not.toHaveBeenCalled();

    const again = apply(repoId, ["src"], {});
    await userEvent.click(await screen.findByRole("button", { name: "Delete them and apply" }));
    await again;
    expect(calls.mock.calls[0]?.[0]).toMatchObject({ entries: ["src"], confirmed: true });
    expect(await getSparseState(repoId)).toMatchObject({ enabled: true, patterns: ["src"] });
    await clickInToast("Undo");
    await waitFor(async () => expect((await getSparseState(repoId)).enabled).toBe(false));
  });

  it("does not ask when nothing is lost", async () => {
    await renderInApp(null);
    await act(() => apply(repoId, ["docs", "mobile"], {}));
    const state = await getSparseState(repoId);
    expect(state.patterns).toEqual(["docs", "mobile"]);
    await act(() => reapply(repoId, state));
    expect(await screen.findByText("Only the chosen files remain")).toBeInTheDocument();
  });

  it("shows the effect of unticking a folder first", async () => {
    await renderApp({ viewId: "sparse" });
    const tree = await screen.findByRole("tree", { name: "Folders of the project" });
    const submit = screen.getByRole("button", { name: "Apply" });
    expect(submit).toBeDisabled();
    const row = within(tree).getByRole("treeitem", { name: /^fixtures, kept/ });
    await userEvent.click(within(row).getByRole("checkbox"));
    const effect = screen.getByRole("complementary", { name: "What will happen" });
    expect(await within(effect).findByText("−2")).toBeInTheDocument();
    expect(submit).toBeEnabled();
    expect((await getSparseState(repoId)).enabled).toBe(false);
  });
});

describe("a shortened history", () => {
  it("is named as git names it", () => {
    expect(deepenCommand({ type: "unshallow" }, "origin")).toBe("git fetch --unshallow origin");
    expect(deepenCommand({ type: "by", commits: 5 }, null)).toBe("git fetch --deepen=5");
  });

  it("is completed from the second tab", async () => {
    await renderApp({ tabs: ["repo-3"], viewId: "sparse" });
    await userEvent.click(await screen.findByRole("tab", { name: "Left on the server" }));
    await userEvent.click(await screen.findByRole("button", { name: "Download the history" }));
    expect(await screen.findByText("Older commits downloaded", {}, { timeout: 4000 })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("The history is cut short")).not.toBeInTheDocument());
  });
});
