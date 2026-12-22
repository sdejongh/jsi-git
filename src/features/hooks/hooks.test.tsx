import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Hook } from "@/bindings/Hook";
import type { Hooks } from "@/bindings/Hooks";
import { renderApp, renderInApp } from "@/test/app";
import { spyOn } from "@/test/spy";
import { clickInToast } from "@/test/toast";
import { removeHook, saveHook, switchHook } from "./actions";
import { mockHandlers } from "./mock";
import { arrange, canStop, groupOf } from "./model";

const repoId = "repo-1";
const call = <T,>(command: string, args: object = {}) =>
  (mockHandlers[command] as (args: object) => T)({ repoId, ...args });
const hook = (name: string) => call<Hooks>("hooks_list").hooks.find((it) => it.name === name) as Hook;

describe("the list", () => {
  it("shows the usual ones and those that exist, and keeps its order when one is turned off", () => {
    const make = (name: string, state: Hook["state"]): Hook => ({
      name,
      state,
      hasSample: false,
      isSymlink: false,
      path: name,
    });
    const hooks = [make("update", "missing"), make("mine", "active"), make("pre-push", "disabled")];
    hooks.push(make("pre-commit", "sample"));
    expect(arrange(hooks, "usual").map(({ name }) => name)).toEqual(["pre-commit", "pre-push", "mine"]);
    expect(arrange(hooks, "all")).toHaveLength(4);
    expect(groupOf("mine")).toBeNull();
    expect([canStop("pre-commit"), canStop("post-commit")]).toEqual([true, false]);
  });
});

describe("changing hooks", () => {
  it("turns one off, and on again with Undo", async () => {
    await renderInApp(null);
    await act(async () => void (await switchHook(repoId, hook("pre-push"), false)));
    expect(hook("pre-push").state).toBe("disabled");
    await clickInToast("Undo");
    await waitFor(() => expect(hook("pre-push").state).toBe("active"));
  });

  it("deletes one, and brings back its text and its state", async () => {
    await renderInApp(null);
    const before = call<string>("hooks_read", { name: "pre-push" });
    await act(async () => void (await switchHook(repoId, hook("pre-push"), false)));
    await act(async () => removeHook(repoId, hook("pre-push")));
    expect(hook("pre-push").state).toBe("sample");
    await screen.findByText("Hook pre-push deleted");
    const undo = screen.getAllByRole("button", { name: "Undo" }).at(-1) as HTMLElement;
    await waitFor(() => expect(undo.closest("[role=region]")).not.toHaveStyle({ pointerEvents: "none" }));
    await userEvent.click(undo);
    await waitFor(() => expect(hook("pre-push").state).toBe("disabled"));
    expect(call("hooks_read", { name: "pre-push" })).toBe(before);
  });

  it("does not write over what changed in the meantime without asking", async () => {
    await renderInApp(null);
    const calls = spyOn(mockHandlers, "hooks_write");
    const saving = saveHook(repoId, hook("pre-push"), "mine\n", "what was shown\n");
    const dialog = await screen.findByRole("alertdialog", { name: "Replace the hook pre-push?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(await saving).toBe(false);
    expect(calls).not.toHaveBeenCalled();
  });
});

describe("the view", () => {
  it("runs nothing by itself, and creates a hook from the example", async () => {
    const runs = spyOn(mockHandlers, "hooks_run");
    await renderApp({ viewId: "hooks" });
    await userEvent.click(await screen.findByRole("option", { name: /Before a commit/ }));
    expect(await screen.findByText(/Nothing runs yet/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: "Create and turn on" }));
    await screen.findByText("Hook pre-commit created: git now runs it");
    expect(hook("pre-commit").state).toBe("active");
    expect(runs).not.toHaveBeenCalled();
  });
});
