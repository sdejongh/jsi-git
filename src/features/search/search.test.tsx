import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SearchResults } from "@/bindings/SearchResults";
import { overrideMock } from "@/ipc/mock";
import { useWorkspace } from "@/stores/workspace";
import { renderApp } from "@/test/app";
import { useSearchStore } from "./store";

let restore: (() => void) | undefined;
afterEach(() => {
  restore?.();
  useSearchStore.setState({ repos: {} });
});

const results: SearchResults = {
  files: [{ path: "src/two\nlines.rs", lines: [{ number: 3, column: 1, text: "needle" }] }],
  matches: 1,
  truncated: true,
};

const searchFor = async (text: string) => {
  const input = await screen.findByRole("textbox", { name: "Text to find" });
  input.focus();
  await userEvent.type(input, `${text}{Enter}`, { skipClick: true });
};

describe("search", { timeout: 90_000 }, () => {
  it("says when it stopped early, and reads further when asked", async () => {
    const grep = vi.fn((_: unknown) => results);
    restore = overrideMock("search_grep", grep);
    await renderApp({ viewId: "search" });
    await searchFor("needle");
    expect(await screen.findByText("Stopped after 1 matching line")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Read up to 20000" }));
    await waitFor(() => expect(grep).toHaveBeenCalledTimes(2));
    expect(grep).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: expect.objectContaining({ maxResults: 20_000 }) }),
    );
    expect(await screen.findByText(/Narrow the search with a longer text/)).toBeInTheDocument();
  });

  it("opens a result at its line from the keyboard", async () => {
    restore = overrideMock("search_grep", () => results);
    await renderApp({ viewId: "search" });
    await searchFor("needle");
    const list = await screen.findByRole("listbox", { name: "Results" }, { timeout: 10_000 });
    await within(list).findAllByRole("option");
    list.focus();
    // The first row is the file, the second its line.
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await waitFor(() => expect(useWorkspace.getState().repos["repo-1"]?.viewId).toBe("files"));
  });
});
