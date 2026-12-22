import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { useUi } from "@/stores/ui";
import { renderApp } from "@/test/app";

it("runs git commands, shows what they print, and asks before the risky ones", async () => {
  await renderApp({ tabs: ["repo-1"] });
  act(() => useUi.getState().set({ activityOpen: true }));
  // No clicks in the panel: without a layout, its separator catches them.
  const tab = await screen.findByRole("tab", { name: "Console" });
  act(() => tab.focus());
  const input = await screen.findByRole("textbox", { name: "Git command" });
  const type = async (text: string) => {
    act(() => input.focus());
    await userEvent.keyboard(text);
  };
  const log = screen.getByRole("log");

  await type("git log -1{Enter}");
  expect(await within(log).findByText(/a81f0c2 git log -1/)).toBeInTheDocument();
  await type("nope{Enter}");
  expect(await within(log).findByText("Exit code 1")).toBeInTheDocument();

  await type("commit -m 'open{Enter}");
  expect(screen.getByText("A quote is not closed")).toBeInTheDocument();
  await userEvent.clear(input);
  await type("{ArrowUp}{ArrowUp}");
  expect(input).toHaveValue("git log -1");

  await userEvent.clear(input);
  await type("gc{Enter}");
  await userEvent.click(await screen.findByRole("button", { name: "Run anyway" }));
  await waitFor(() => expect(within(log).getByText(/a81f0c2 git gc/)).toBeInTheDocument());
});
