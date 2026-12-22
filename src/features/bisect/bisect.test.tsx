import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { overrideMock } from "@/ipc/mock";
import { renderApp } from "@/test/app";
import { mockHandlers } from "./mock";
import { useBisectStore } from "./store";

let restore: (() => void) | undefined;
afterEach(async () => {
  restore?.();
  // The mock keeps the search between tests.
  await (mockHandlers.bisect_reset as (args: unknown) => unknown)({ repoId: "repo-1" });
  useBisectStore.setState({ forms: {}, runs: {}, marking: {} });
});

const begin = async () => {
  useBisectStore.getState().edit("repo-1", { good: "HEAD~12" });
  await renderApp({ viewId: "bisect" });
  (await screen.findByRole("button", { name: "Start searching" })).focus();
  await userEvent.keyboard("{Enter}");
  await screen.findByText("Does the problem happen here?", {}, { timeout: 10_000 });
};
/* The banner offers the same answers: those of the view come last. */
const answer = (name: string) => screen.getAllByRole("button", { name }).at(-1) as HTMLElement;

describe("bisect", { timeout: 30_000 }, () => {
  it("narrows down to one commit, answering from the keyboard", async () => {
    await begin();
    expect(screen.getByText(/12 commits left to examine/)).toHaveTextContent("About 4 tests left.");
    for (let i = 0; i < 6 && !screen.queryByText("The problem appeared with this commit"); i++) {
      const button = answer("It is broken");
      await waitFor(() => expect(button).toBeEnabled());
      button.focus();
      await userEvent.keyboard("{Enter}");
      await waitFor(() => expect(useBisectStore.getState().marking["repo-1"]).toBe(false));
    }
    expect(await screen.findByText("The problem appeared with this commit")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Revert it…" })).toBeInTheDocument();
  });

  it("warns before running a command, and runs nothing until accepted", async () => {
    const run = vi.fn(mockHandlers.bisect_run as (args: unknown) => unknown);
    restore = overrideMock("bisect_run", run);
    await begin();
    await userEvent.click(screen.getByText("Let a command answer"));
    await userEvent.type(
      await screen.findByRole("textbox", { name: "Command that tests a version" }),
      "npm test",
    );
    await userEvent.click(screen.getByRole("button", { name: "Run automatically…" }));
    const dialog = await screen.findByRole("alertdialog");
    const confirm = within(dialog).getByRole("button", { name: "Run the command" });
    expect(confirm).toBeDisabled();
    expect(run).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("checkbox"));
    await userEvent.click(confirm);
    await waitFor(() => expect(run).toHaveBeenCalledWith(expect.objectContaining({ command: "npm test" })));
    const output = await screen.findByRole("region", { name: "Output of the command" });
    await waitFor(() => expect(output).toHaveTextContent("exit code"), { timeout: 20_000 });
  });
});
