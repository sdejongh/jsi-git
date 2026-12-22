import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { InspectedRef } from "@/bindings/InspectedRef";
import type { Replacement } from "@/bindings/Replacement";
import { renderApp, renderInApp } from "@/test/app";
import { spyOn } from "@/test/spy";
import { clickInToast } from "@/test/toast";
import { graft, inspect, moveRef, removeRef } from "./actions";
import { mockHandlers } from "./mock";
import { actorDate, expectedOf, isRefName } from "./model";
import { step, visit } from "./trail";

const repoId = "repo-1";
const call = <T,>(command: string, args: object = {}) =>
  (mockHandlers[command] as (args: object) => T)({ repoId, ...args });
const refNamed = (name: string) =>
  call<InspectedRef[]>("plumbing_refs").find((ref) => ref.name === name) as InspectedRef;
const replacements = () => call<Replacement[]>("replace_list");

describe("words and names", () => {
  it("only takes full names of refs", () => {
    expect(["refs/heads/a", "refs/x/a b", "main", "refs/heads", "--force"].map(isRefName)).toEqual([
      true,
      false,
      false,
      false,
      false,
    ]);
  });

  it("shows a date where the person was", () => {
    const actor = { name: "A", email: "a", time: 1_700_000_000, offset: "-0330" };
    // 22:13:20 UTC.
    expect(actorDate(actor, "en")).toBe("Nov 14, 2023, 6:43:20 PM -0330");
  });

  it("refuses to move a ref that has moved since", () => {
    expect(expectedOf(null)).toEqual({ type: "absent" });
    expect(expectedOf({ oid: "abc" } as InspectedRef)).toEqual({ type: "at", oid: "abc" });
  });
});

describe("the inspector", () => {
  it("follows the links, and comes back", async () => {
    await renderApp({ viewId: "internals" });
    act(() => inspect(repoId, "HEAD"));
    await userEvent.click((await screen.findAllByRole("button", { name: /^[0-9a-f]{40}$/ }))[0] as Element);
    await userEvent.click(await screen.findByRole("button", { name: "README.md" }));
    expect(await screen.findByText(/# Harbor API/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Previous object" }));
    expect(await screen.findByRole("option", { name: /package\.json/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Next object" }));
    expect(await screen.findByText(/# Harbor API/)).toBeInTheDocument();
  });

  it("forgets what was ahead when another way is taken", async () => {
    await renderApp({ viewId: "internals" });
    act(() => {
      visit(repoId, "HEAD~1");
      visit(repoId, "HEAD~2");
      step(repoId, -1);
      visit(repoId, "HEAD~3");
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Next object" })).toBeDisabled());
    expect(screen.getByLabelText("Object to show")).toHaveValue("HEAD~3");
  });
});

describe("references", () => {
  it("creates one, and undoes it", async () => {
    await renderInApp(null);
    await act(async () => void (await moveRef(repoId, null, "refs/archive/one", "HEAD", null)));
    expect(refNamed("refs/archive/one")).toBeDefined();
    await clickInToast("Undo");
    await waitFor(() => expect(refNamed("refs/archive/one")).toBeUndefined());
  });

  it("asks before touching a symbolic one, which no restore point covers", async () => {
    await renderInApp(null);
    const calls = spyOn(mockHandlers, "plumbing_delete_symbolic_ref");
    const removing = removeRef(repoId, refNamed("refs/remotes/origin/HEAD"));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("refs/remotes/origin/main");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await removing;
    expect(calls).not.toHaveBeenCalled();
  });
});

describe("replacements", () => {
  it("gives a commit other parents, and takes them back", async () => {
    await renderInApp(null);
    await act(async () => void (await graft(repoId, "HEAD", [], false)));
    expect(replacements()).toHaveLength(1);
    await clickInToast("Undo");
    await waitFor(() => expect(replacements()).toHaveLength(0));
  });

  it("does not replace a replacement without asking", async () => {
    await renderApp({ viewId: "internals" });
    await act(async () => void (await graft(repoId, "HEAD", [], false)));
    const calls = spyOn(mockHandlers, "replace_graft");
    await userEvent.click(await screen.findByRole("tab", { name: "Replacements" }));
    await userEvent.click(await screen.findByRole("button", { name: "Change the parents of a commit…" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText("Commit"), "HEAD");
    await userEvent.click(within(dialog).getByRole("button", { name: "Change the parents" }));
    const force = await within(dialog).findByLabelText("It is already replaced: use this one instead");
    expect(calls).not.toHaveBeenCalled();
    await userEvent.click(force);
    await userEvent.click(within(dialog).getByRole("button", { name: "Change the parents" }));
    await waitFor(() => expect(calls.mock.calls[0]?.[0]).toMatchObject({ force: true, parents: [] }));
  });
});

it("tries the conversion of the storage before asking", async () => {
  const calls = spyOn(mockHandlers, "plumbing_migrate_ref_format");
  await renderApp({ viewId: "internals" });
  await userEvent.click(await screen.findByRole("tab", { name: "Storage" }));
  await userEvent.click(await screen.findByRole("button", { name: "Convert…" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(calls.mock.calls.map(([args]) => args.dryRun)).toEqual([true]);
  await userEvent.click(within(dialog).getByRole("button", { name: "Convert" }));
  await waitFor(() => expect(calls.mock.calls.map(([args]) => args.dryRun)).toEqual([true, false]));
});
