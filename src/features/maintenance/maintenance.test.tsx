import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { ObjectCounts } from "@/bindings/ObjectCounts";
import { renderApp, renderInApp } from "@/test/app";
import { spyOn } from "@/test/spy";
import { cleanUp } from "./actions";
import { mockHandlers } from "./mock";
import { gcCommand, tidinessOf } from "./model";

const counts: ObjectCounts = {
  loose: 0,
  looseSizeKib: 0,
  inPack: 0,
  packs: 1,
  packSizeKib: 0,
  prunePackable: 0,
  garbage: 0,
  garbageSizeKib: 0,
};

describe("the health of a repository", () => {
  it("follows the limits of git", () => {
    expect(tidinessOf(counts)).toBe("tidy");
    expect(tidinessOf({ ...counts, loose: 1000 })).toBe("soon");
    expect(tidinessOf({ ...counts, garbage: 1 })).toBe("soon");
    expect(tidinessOf({ ...counts, packs: 50 })).toBe("untidy");
  });
});

describe("cleaning up", () => {
  it("shows the exact command", () => {
    expect(gcCommand({ prune: "now", aggressive: true })).toBe("git gc --aggressive --prune=now");
    expect(gcCommand({ keepReflogs: true })).toContain("gc.reflogExpireUnreachable=never");
  });

  it("asks nothing, because it deletes nothing", async () => {
    await renderInApp(null);
    const calls = spyOn(mockHandlers, "maint_gc");
    await act(() => cleanUp("repo-1"));
    expect(await screen.findByText(/^Clean: /)).toBeInTheDocument();
    expect(calls.mock.calls[0]?.[0]).toMatchObject({
      options: { prune: "never", keepReflogs: true },
      confirmed: false,
    });
  });

  it("deletes for good only once it is understood", async () => {
    const calls = spyOn(mockHandlers, "maint_gc");
    await renderApp({ viewId: "maintenance" });
    await userEvent.click(await screen.findByRole("button", { name: "See what is unused…" }));
    const confirm = await screen.findByRole("button", { name: "Delete for good" });
    expect(confirm).toBeDisabled();
    await userEvent.click(await screen.findByLabelText("I understand that this cannot be undone"));
    await userEvent.click(confirm);
    await screen.findByText("What nothing used has been deleted");
    expect(calls.mock.calls.map(([args]) => args.confirmed)).toEqual([true]);
  });
});

it("never turns on a schedule without saying what it changes", async () => {
  const calls = spyOn(mockHandlers, "maint_start_schedule");
  await renderApp({ viewId: "maintenance" });
  await userEvent.click(await screen.findByRole("tab", { name: "Automatic and speed" }));
  await userEvent.click(await screen.findByRole("button", { name: "Turn on…" }));
  expect(await screen.findByRole("alertdialog").catch(() => screen.findByRole("dialog"))).toHaveTextContent(
    "A scheduled task is added to your user account",
  );
  expect(calls).not.toHaveBeenCalled();
});
