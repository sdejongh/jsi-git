import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect } from "vitest";

/** Clicks a button of a toast. Radix ignores clicks there until the first toast is registered, one render later. */
export async function clickInToast(name: string): Promise<void> {
  const button = await screen.findByRole("button", { name });
  await waitFor(() => expect(button.closest("[role=region]")).not.toHaveStyle({ pointerEvents: "none" }), {
    interval: 5,
  });
  await userEvent.click(button);
}
