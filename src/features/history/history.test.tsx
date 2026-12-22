import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LogRow } from "@/bindings/LogRow";
import { openDialog } from "@/components";
import { mockRepo, overrideMock } from "@/ipc/mock";
import { useWorkspace } from "@/stores/workspace";
import { renderApp, renderInApp } from "@/test/app";
import { mockHandlers } from "./mock";
import { useHistory } from "./store";

const list = () => screen.findByRole("listbox", { name: "History" });
const selection = () => useWorkspace.getState().selections["repo-1/history"] ?? [];
const commits = () => mockRepo("repo-1").commits;
const open = async () => {
  await renderApp({ tabs: ["repo-1"], viewId: "history" });
  const element = await list();
  await within(element).findAllByRole("option");
  return element;
};
const search = () => screen.getByRole("searchbox", { name: "Search commit messages" });
/*
 * Typing without the click: jsdom gives every element the same empty box, so the resizable panes take any
 * click for one on their separator and steal the focus.
 */
const typeSearch = async (text: string) => {
  search().focus();
  await userEvent.type(search(), text, { skipClick: true });
};

let restore: (() => void) | undefined;
afterEach(() => {
  restore?.();
  useHistory.setState({ filters: {}, reveal: {} });
});

/** Records the calls of a command and lets the mock answer. */
function spy(command: string) {
  const calls = vi.fn(mockHandlers[command] as (args: unknown) => unknown);
  restore = overrideMock(command, calls);
  return calls;
}

// The first render of the whole application is slow in jsdom, and typing renders it at every letter.
describe("history filters", { timeout: 20_000 }, () => {
  it("filters as typed, says the graph is gone, and removes the filter from its chip", async () => {
    const calls = spy("log_page");
    const element = await open();
    expect(element.querySelector("svg[data-shape]")).not.toBeNull();
    await typeSearch("bucket");
    await waitFor(() => expect(element.querySelector("svg[data-shape]")).toBeNull());
    expect(screen.getByText(/Graph hidden/)).toBeInTheDocument();
    // One query for the whole word, not one per letter.
    expect(calls.mock.calls.length).toBeLessThan(5);
    await userEvent.click(screen.getByRole("button", { name: "Remove the “Message” filter" }));
    await waitFor(() => expect(element.querySelector("svg[data-shape]")).not.toBeNull());
    expect(screen.queryByText(/Graph hidden/)).not.toBeInTheDocument();
  });

  it("has its own state for no result, with a way out", async () => {
    await open();
    await typeSearch("nothing says this");
    expect(await screen.findByText("No commit matches")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await list()).toBeInTheDocument();
    expect(search()).toHaveValue("");
  });

  it("sends the filters of the panel to git", async () => {
    const calls = spy("log_page");
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Filters" }));
    await userEvent.click(await screen.findByRole("checkbox", { name: /Without merge commits/ }));
    await waitFor(() =>
      expect(calls).toHaveBeenLastCalledWith(
        expect.objectContaining({ query: expect.objectContaining({ filter: { merges: false } }) }),
      ),
    );
  });
});

describe("history selection and keyboard", () => {
  it("moves with the arrows, Page, Home and End", async () => {
    const element = await open();
    element.focus();
    await userEvent.keyboard("{ArrowDown}");
    const first = selection()[0];
    await userEvent.keyboard("{PageDown}");
    expect(selection()).not.toContain(first);
    await userEvent.keyboard("{Home}");
    expect(selection()).toEqual([first]);
    await userEvent.keyboard("{End}");
    // The last row read so far.
    expect(selection()).toEqual([commits()[499]?.oid]);
  });

  it("jumps to the parent and back to the child with Alt and the arrows", async () => {
    const element = await open();
    const [head] = commits();
    await userEvent.click(within(element).getByRole("option", { name: /refs: feat\/rate-limits/ }));
    element.focus();
    await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}");
    expect(selection()).toEqual([head?.parents[0]]);
    await userEvent.keyboard("{Alt>}{ArrowUp}{/Alt}");
    expect(selection()).toEqual([head?.oid]);
  });

  it("selects a range, newest first, and compares two commits", async () => {
    const element = await open();
    element.focus();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Shift>}{ArrowDown}{/Shift}");
    expect(selection()).toHaveLength(2);
    expect(await screen.findByRole("heading", { name: "Comparison" })).toBeInTheDocument();
    await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
    expect(await screen.findByRole("heading", { name: "3 commits selected" })).toBeInTheDocument();
  });

  it("copies the hash from the menu", async () => {
    const element = await open();
    const user = userEvent.setup();
    element.focus();
    await user.keyboard("{ArrowDown}{ArrowDown}{Shift>}{F10}{/Shift}");
    await user.click(await screen.findByRole("menuitem", { name: "Copy hash" }));
    expect(await navigator.clipboard.readText()).toBe(selection()[0]);
  });
});

describe("history loading", () => {
  it("reads further pages until it finds the commit asked for", async () => {
    const calls = spy("log_page");
    await open();
    const target = commits()[1700];
    await userEvent.click(screen.getByRole("button", { name: "Go to commit" }));
    await userEvent.type(
      await screen.findByRole("textbox", { name: "Hash, branch or tag" }),
      "HEAD~0{Control>}a{/Control}",
    );
    await userEvent.keyboard(`${target?.oid.slice(0, 12)}{Enter}`);
    await waitFor(() => expect(useHistory.getState().reveal["repo-1"]).toBeUndefined(), { timeout: 4000 });
    expect(selection()).toEqual([target?.oid]);
    // Pages of 500: the fourth holds the commit, and each starts where the previous ended.
    const skips = calls.mock.calls.map(([args]) => (args as { cursor: { skip: number } | null }).cursor);
    expect(skips).toHaveLength(4);
    expect(skips[0]).toBeNull();
  });

  it("explains a revision that does not exist", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Go to commit" }));
    await userEvent.type(await screen.findByRole("textbox", { name: "Hash, branch or tag" }), "nope{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("unknown revision");
    // Dialogs outlive the render: close it for the next test.
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  });

  it("shows the error of the log and tries again", async () => {
    restore = overrideMock("log_page", () => {
      throw { kind: "LockHeld", message: "locked" };
    });
    await renderApp({ tabs: ["repo-1"], viewId: "history" });
    expect(await screen.findByText("Another git process is running")).toBeInTheDocument();
    restore();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await list()).toBeInTheDocument();
  });

  it("says when a repository has no commit", async () => {
    restore = overrideMock("log_page", () => ({ rows: [] as LogRow[], next: null }));
    await renderApp({ tabs: ["repo-1"], viewId: "history" });
    expect(await screen.findByText("No commit yet")).toBeInTheDocument();
  });
});

describe("commit detail", () => {
  it("shows the message, the files and the links to parents", async () => {
    const element = await open();
    const [head] = commits();
    await userEvent.click(within(element).getByRole("option", { name: /refs: feat\/rate-limits/ }));
    expect(await screen.findByRole("heading", { name: head?.subject })).toBeInTheDocument();
    expect(await screen.findByRole("listbox", { name: "Files" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("radio", { name: "Tree" }));
    expect(screen.getByRole("tree", { name: "Files" })).toBeInTheDocument();
    useHistory.getState().setFileLayout("list");
    const parent = head?.parents[0] as string;
    await userEvent.click(screen.getByRole("button", { name: `Go to commit ${parent.slice(0, 8)}` }));
    expect(selection()).toEqual([parent]);
    expect(
      await screen.findByRole("button", { name: `Go to commit ${head?.oid.slice(0, 8)}` }),
    ).toBeInTheDocument();
  });

  it("opens the statistics and filters by the author chosen", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Statistics by author" }));
    const table = await screen.findByRole("table", { name: "Statistics by author" });
    const [first] = within(table).getAllByRole("button");
    await userEvent.click(first as HTMLElement);
    expect(await screen.findByRole("list", { name: "Active filters" })).toHaveTextContent(
      /Author.*@example\.org/,
    );
  });

  it("follows some lines from commit to commit, in the real viewer", async () => {
    const { LineHistoryDialog } = await import("./LineHistoryDialog");
    await renderInApp(null);
    act(() => void openDialog(<LineHistoryDialog repoId="repo-1" path="src/config.rs" />));
    expect(await screen.findByText("Choose the lines to follow")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show history" }));
    const entries = within(await screen.findByRole("listbox", { name: "Line history" }));
    const [first, second] = await entries.findAllByRole("option");
    expect(first).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByRole("grid", { name: /config\.rs/ })).toBeInTheDocument();
    await userEvent.click(second as HTMLElement);
    await waitFor(() => expect(second).toHaveAttribute("aria-selected", "true"));
    expect(screen.queryByRole("button", { name: /Stage/ })).not.toBeInTheDocument();
  });
});
