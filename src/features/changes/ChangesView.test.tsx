import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runCommand } from "@/extensions";
import { overrideMock } from "@/ipc/mock";
import { editFile } from "@/ipc/mock/worktree";
import { prepare, renderApp, type TestOptions } from "@/test/app";
import { useChangesStore } from "./store";

const restores: (() => void)[] = [];
const override = (...args: Parameters<typeof overrideMock>) => restores.push(overrideMock(...args));

// Loaded with the view, which takes a while the first time on a busy machine.
beforeAll(async () => {
  await Promise.all([prepare(), import("./ChangesList"), import("./FileDiff")]);
}, 60_000);
beforeEach(() => useChangesStore.setState({ layout: "list", showIgnored: false, filters: {} }));
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
  // Toasts outlive the page that showed them.
  act(() => {
    for (const close of document.querySelectorAll<HTMLElement>("li button[aria-label=Close]")) close.click();
  });
});

const show = (options: TestOptions = {}) => renderApp({ viewId: "changes", ...options });
const tree = () => screen.findByRole("tree", { name: "Changes" });
/** What the list shows, group by group: "Ready to commit" to its files. */
function groups(): Record<string, string[]> {
  const found: Record<string, string[]> = {};
  let group = "";
  for (const row of within(screen.getByRole("tree", { name: "Changes" })).getAllByRole("treeitem")) {
    const text = row.textContent ?? "";
    const title = /^(In conflict|Ready to commit|Not staged|New files|Ignored|Changes hidden)/.exec(
      text,
    )?.[0];
    if (title && row.getAttribute("aria-level") === "1") {
      group = title;
      found[group] = [];
    } else found[group]?.push(/[\p{L}\w .-]+\.\w+/u.exec(text.slice(1))?.[0] ?? text);
  }
  return found;
}
const filesOf = (group: string) => (groups()[group] ?? []).join(" ");
const row = async (name: RegExp, index = 0) =>
  (await within(await tree()).findAllByRole("treeitem", { name }))[index] as HTMLElement;
/** That of the message, not the one of the header. */
const undoOffer = () =>
  waitFor(() => {
    const [offer] = screen.getAllByRole("button", { name: "Undo" }).filter((item) => item.closest("li"));
    if (!offer) throw new Error("no message offers to undo");
    return offer;
  });
const button = (name: string | RegExp) => screen.findByRole("button", { name });

describe("moving files", () => {
  it("stages and unstages a file with its checkbox", async () => {
    await show();
    await userEvent.click(await screen.findByRole("checkbox", { name: "Include src/config.rs" }));
    await waitFor(() => expect(filesOf("Ready to commit")).toContain("config.rs"));
    expect(filesOf("Not staged")).not.toContain("config.rs");
    await userEvent.click(
      await screen.findByRole("checkbox", { name: "Remove src/config.rs from the commit" }),
    );
    await waitFor(() => expect(filesOf("Not staged")).toContain("config.rs"));
  });

  it("stages a group, deleted files included", async () => {
    await show();
    await tree();
    await userEvent.click((await screen.findAllByRole("button", { name: "Stage all" }))[0] as HTMLElement);
    await waitFor(() => expect(filesOf("Ready to commit")).toContain("throttle.rs"));
    expect(filesOf("New files")).toContain("limits.md");
  });

  it("moves the selection with Space, then selects the next file", async () => {
    const stage = vi.fn((_: unknown) => undefined);
    override("stage_paths", stage);
    await show();
    await userEvent.click(await row(/config\.rs/));
    fireEvent.click(await row(/throttle\.rs/), { ctrlKey: true });
    (await tree()).focus();
    await userEvent.keyboard(" ");
    await waitFor(() => expect(stage).toHaveBeenCalledTimes(1));
    expect(stage.mock.calls[0]?.[0]).toMatchObject({
      repoId: "repo-1",
      paths: ["src/config.rs", "src/legacy/throttle.rs"],
    });
    await waitFor(async () => expect(await row(/session\.rs/, 1)).toHaveAttribute("aria-selected", "true"));
  });

  it("discards with Delete, without asking, and brings the file back with Undo", async () => {
    await show();
    await userEvent.click(await row(/config\.rs/));
    (await tree()).focus();
    await userEvent.keyboard("{Delete}");
    await waitFor(() => expect(filesOf("Not staged")).not.toContain("config.rs"));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    // Without the pointer: in jsdom every box is the same, and the resizable panes take it for theirs.
    fireEvent.click(await undoOffer());
    await waitFor(() => expect(filesOf("Not staged")).toContain("config.rs"));
  });

  it("puts the file back when git refuses", async () => {
    override("stage_paths", () => {
      throw { kind: "unknown", message: "index.lock", detail: "", command: null };
    });
    await show();
    await userEvent.click(await screen.findByRole("checkbox", { name: "Include src/config.rs" }));
    await waitFor(() => expect(filesOf("Not staged")).toContain("config.rs"));
  });
});

describe("the list", () => {
  it("filters, and shows folders", async () => {
    await show();
    await tree();
    act(() => useChangesStore.setState({ layout: "tree" }));
    expect(await row(/middleware/)).toHaveAttribute("aria-expanded", "true");
    await act(() => runCommand("changes.filter"));
    const filter = await screen.findByRole("searchbox", { name: "Filter the files" });
    filter.focus();
    await userEvent.type(filter, "limits", { skipClick: true });
    await waitFor(() => expect(filesOf("Ready to commit")).toBe(""));
    expect(await row(/limits\.md/)).toBeInTheDocument();
  });

  it("offers the next useful step when everything is saved", async () => {
    await show({ tabs: ["repo-3"] });
    expect(await screen.findByText("All your work is saved")).toBeInTheDocument();
    expect(await button("Open the folder")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Summary" })).not.toBeInTheDocument();
  });
});

it("offers to undo the latest operation only", async () => {
  await show();
  await userEvent.click(await row(/config\.rs/));
  (await tree()).focus();
  await userEvent.keyboard("{Delete}");
  await undoOffer();
  await waitFor(() => expect(filesOf("Not staged")).not.toContain("config.rs"));
  await userEvent.keyboard("{Delete}");
  await waitFor(() => expect(filesOf("Not staged")).not.toContain("throttle.rs"));
  await undoOffer();
  const offers = screen.getAllByRole("button", { name: "Undo" }).filter((item) => item.closest("li"));
  expect(offers).toHaveLength(1);
});

describe("a part of a file", () => {
  it("stages a block, exactly as it was read", async () => {
    const stage = vi.fn((_: unknown) => undefined);
    override("stage_lines", stage);
    await show();
    await userEvent.click(await row(/config\.rs/));
    await userEvent.click((await screen.findAllByRole("button", { name: "Stage block" }))[1] as HTMLElement);
    await waitFor(() => expect(stage).toHaveBeenCalled());
    const [{ change }] = stage.mock.calls[0] as [{ change: Record<string, unknown> }];
    expect(change).toMatchObject({ path: "src/config.rs", hunks: [{ hunk: 1 }] });
    expect(change.fingerprint).toEqual(expect.any(String));
    expect(change.options).toBeDefined();
  });

  it("stages chosen lines, and leaves the rest where it is", async () => {
    await show();
    await userEvent.click(await row(/config\.rs/));
    const grid = await screen.findByRole("grid", { name: /config\.rs/ });
    grid.focus();
    // Down to the first changed line, which is selected, then staged.
    await userEvent.keyboard("n{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown} ");
    await userEvent.click(await button("Stage 1 line"));
    await waitFor(() => expect(filesOf("Ready to commit")).toContain("config.rs"));
    expect(filesOf("Not staged")).toContain("config.rs");
    // Still reading what is not staged.
    expect(await screen.findByText("see the staged part")).toBeInTheDocument();
  });

  it("goes on with the next file after the last block", async () => {
    await show();
    await userEvent.click(await row(/session\.rs/, 1));
    const blocks = (await screen.findAllByRole("button", { name: "Stage block" })).length;
    for (let left = blocks; left > 0; left--) {
      await waitFor(() => expect(screen.getAllByRole("button", { name: "Stage block" })).toHaveLength(left));
      await userEvent.click(screen.getAllByRole("button", { name: "Stage block" })[0] as HTMLElement);
    }
    await waitFor(() => expect(filesOf("Not staged")).not.toContain("session.rs"));
    await waitFor(() =>
      expect(screen.getAllByRole("treeitem", { selected: true })[0]).not.toHaveTextContent("session.rs"),
    );
  });

  it("does nothing with an outdated display, and says so", async () => {
    await show();
    await userEvent.click(await row(/config\.rs/));
    const [block] = await screen.findAllByRole("button", { name: "Stage block" });
    editFile("repo-1", "src/config.rs", (text) => `// new\n${text}`);
    fireEvent.click(block as HTMLElement);
    expect(await screen.findByText("The file has just changed")).toBeInTheDocument();
    expect(filesOf("Ready to commit")).not.toContain("config.rs");
  });
});
