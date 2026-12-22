import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mockError, mockRepo, overrideMock } from "@/ipc/mock";
import { prepare, renderApp, type TestOptions } from "@/test/app";
import { findStashPoint } from "./banner/run";
import { closeSession } from "./editor/session";
import { getActiveEditor, useSeenConflicts } from "./store";

const restores: (() => void)[] = [];
const override = (...args: Parameters<typeof overrideMock>) => restores.push(overrideMock(...args));

// Loaded with the view, which takes a while the first time on a busy machine.
beforeAll(async () => {
  await Promise.all([prepare(), import("./ConflictsView"), import("./editor/TextResolver")]);
}, 60_000);

beforeEach(() => {
  useSeenConflicts.setState({ repos: {} });
  closeSession("repo-2", "package.json");
  closeSession("repo-2", "src/pages/Billing.tsx");
});
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
  // Toasts outlive the page that showed them.
  act(() => {
    for (const close of document.querySelectorAll<HTMLElement>("li button[aria-label=Close]")) close.click();
  });
});

const show = (repo: string, options: TestOptions = {}) =>
  renderApp({ tabs: [repo], viewId: "conflicts", ...options });
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const click = async (name: string | RegExp) => userEvent.click(await button(name));
const file = async (name: RegExp) => userEvent.click(await screen.findByRole("treeitem", { name }));
const editorReady = (repo: string) => waitFor(() => expect(getActiveEditor(repo)).not.toBeNull());

describe("resolving in Guided", () => {
  it("leads a beginner from the first conflict to the end of the merge", async () => {
    await show("repo-2");
    expect(await screen.findByText("Your current branch. It receives the merge.")).toBeInTheDocument();
    expect(screen.getByText("The branch you are merging in.")).toBeInTheDocument();

    await click("Keep release/4.2");
    await click("Mark as resolved");
    expect(await screen.findByText("package.json is resolved")).toBeInTheDocument();
    expect(await screen.findByText("1 of 2 resolved")).toBeInTheDocument();

    await click("Keep main");
    await click("Next choice to make");
    await click("Both, main first");
    await userEvent.click(
      (await screen.findAllByRole("button", { name: "Next conflict" })).at(-1) as Element,
    );
    await click("Neither");
    await click("Mark as resolved");
    expect(await screen.findByText("All conflicts are resolved")).toBeInTheDocument();

    await userEvent.click((await screen.findAllByRole("button", { name: "Continue" })).at(-1) as Element);
    expect(await screen.findByText("Merge completed")).toBeInTheDocument();
  });

  it("sends the choices and the fingerprint as they were read", async () => {
    const resolve = vi.fn((_: unknown) => 0);
    override("conflict_resolve_regions", resolve);
    await show("repo-2");
    await click("Both, release/4.2 first");
    await click("Mark as resolved");
    await waitFor(() => expect(resolve).toHaveBeenCalled());
    expect(resolve.mock.calls[0]?.[0]).toMatchObject({
      repoId: "repo-2",
      path: "package.json",
      fingerprint: "package.json@0",
      choices: [{ type: "theirsThenOurs" }],
    });
  });

  it("shows what is left instead of saving too early", async () => {
    await show("repo-2");
    await file(/Billing/);
    await click("3 conflicts left");
    expect(screen.queryByText(/is resolved/)).not.toBeInTheDocument();
    expect(await button("Keep main")).toBeInTheDocument();
  });
});

describe("a file that changed meanwhile", () => {
  it("keeps the choices and offers to reload", async () => {
    let isStale = true;
    const resolve = vi.fn((_: unknown) => {
      if (isStale) throw mockError("staleDiff", "The file changed");
      return 0;
    });
    override("conflict_resolve_regions", resolve);
    await show("repo-2");
    await click("Keep main");
    const { mockInvoke } = await import("@/ipc/mock");
    const read = await mockInvoke("conflict_read", { repoId: "repo-2", path: "package.json" });
    override("conflict_read", () => ({ ...(read as object), fingerprint: "newer" }));

    await click("Mark as resolved");
    expect(await screen.findByText("This file has changed on disk")).toBeInTheDocument();
    expect(screen.queryByText("package.json is resolved")).not.toBeInTheDocument();
    expect(await button("main is kept")).toBeInTheDocument();

    isStale = false;
    await click("Reload and keep my choices");
    expect(await button("main is kept")).toBeInTheDocument();
    await click("Mark as resolved");
    await waitFor(() => expect(resolve).toHaveBeenCalledTimes(2));
    expect(resolve.mock.calls[1]?.[0]).toMatchObject({ fingerprint: "newer", choices: [{ type: "ours" }] });
  });
});

describe("naming the sides", () => {
  it("never calls them ours and theirs", async () => {
    for (const repo of ["repo-2", "repo-6"]) {
      const { unmount } = await show(repo);
      await editorReady(repo);
      expect(document.body.textContent).not.toMatch(/\b(ours|theirs)\b/i);
      unmount();
    }
  });

  it("explains both sides of a rebase", async () => {
    await show("repo-6");
    expect(await screen.findByText(/^The new starting point of refactor\/shaders/)).toBeInTheDocument();
    expect(await screen.findByText("Your commit from refactor/shaders, being replayed.")).toBeInTheDocument();
    expect(await screen.findAllByText("“perf: compute waves on the GPU”")).not.toHaveLength(0);
    expect(await screen.findByText("Step 3 of 8")).toBeInTheDocument();
  });

  it("speaks French", async () => {
    await show("repo-2", { language: "fr" });
    expect(await screen.findByText("Fusion de release/4.2 dans main")).toBeInTheDocument();
    expect(await button("Garder main")).toBeInTheDocument();
  });
});

describe("keyboard", () => {
  it("resolves a file without the mouse in Compact", async () => {
    await show("repo-2", { mode: "compact" });
    await file(/Billing/);
    await editorReady("repo-2");
    await screen.findByText("Conflict 1 of 3");
    await userEvent.keyboard("{Alt>}1{ArrowDown}2{ArrowDown}3{/Alt}");
    expect(await button("Mark as resolved")).toBeInTheDocument();
    expect(screen.getByText("Conflict 3 of 3")).toBeInTheDocument();
    await userEvent.keyboard("{Control>}z{/Control}");
    expect(await button("1 conflict left")).toBeInTheDocument();
    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{Enter}{/Control}");
    expect(await screen.findByText("Billing.tsx is resolved")).toBeInTheDocument();
  });

  it("does not undo an operation of git when the choices are all undone", async () => {
    const undo = vi.fn();
    override("undo_undo", undo);
    await show("repo-2", { mode: "compact" });
    await editorReady("repo-2");
    await userEvent.keyboard("{Alt>}1{/Alt}{Control>}zz{/Control}");
    expect(undo).not.toHaveBeenCalled();
  });

  it("works from a button that opens a menu", async () => {
    await show("repo-2", { mode: "compact" });
    await file(/Billing/);
    act(() => screen.getByRole("button", { name: "Actions on this file" }).focus());
    await editorReady("repo-2");
    await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}");
    expect(await screen.findByText("Conflict 2 of 3")).toBeInTheDocument();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});

describe("other kinds of files", () => {
  it("says what each choice does to a file deleted on one side", async () => {
    const take = vi.fn();
    override("conflict_resolve_with_side", take);
    await show("repo-11");
    await file(/offline\.md/);
    expect(
      await screen.findByText(
        "offline.md will be removed from your project, as in main. It stays in the history.",
      ),
    ).toBeInTheDocument();
    await click("Delete the file");
    await waitFor(() =>
      expect(take).toHaveBeenCalledWith(
        expect.objectContaining({ paths: ["docs/offline.md"], side: "ours" }),
      ),
    );
  });

  it("sends a name that is not UTF-8 back as it came", async () => {
    const read = vi.fn((_: { path: string }) => {
      throw mockError("unknown", "stop here");
    });
    override("conflict_read", read);
    await show("repo-11");
    await file(/r\\xE9sum\\xE9\.txt/);
    await waitFor(() =>
      expect(read).toHaveBeenCalledWith(expect.objectContaining({ path: "docs/r\u0000e9sum\u0000e9.txt" })),
    );
  });

  it("settles both names of a renamed file at once", async () => {
    const take = vi.fn();
    override("conflict_resolve_with_side", take);
    await show("repo-11");
    await file(/distance\.ts/);
    await click("Name it geography.ts");
    await waitFor(() => expect(take).toHaveBeenCalled());
    expect(take.mock.calls[0]?.[0].paths).toHaveLength(3);
    expect(take.mock.calls[0]?.[0].side).toBe("theirs");
  });
});

describe("the operation in progress", () => {
  it("explains why it cannot continue", async () => {
    await show("repo-2");
    await click("Continue");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("2 files are still in conflict")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: /Billing/ }));
    expect(await button("3 conflicts left")).toBeInTheDocument();
  });

  it("offers a choice when the commit became empty", async () => {
    const next = vi.fn((args: { options: { allowEmpty?: boolean } }) => {
      if (!args.options.allowEmpty) throw mockError("nothingToCommit", "nothing to commit");
      return { outcome: { type: "completed", head: "x" }, output: "", autostashConflict: false };
    });
    override("conflict_list", () => []);
    override("rebase_continue", next);
    await show("repo-6");
    await userEvent.click((await screen.findAllByRole("button", { name: "Continue" }))[0] as Element);
    await click("Keep it empty");
    expect(await screen.findByText("Rebase completed")).toBeInTheDocument();
    expect(next).toHaveBeenCalledTimes(2);
  });

  it("stops again at the next conflict of a rebase", async () => {
    await show("repo-6");
    await click("Skip this commit");
    expect(await screen.findByText("The next commit has 1 file in conflict.")).toBeInTheDocument();
    expect(await screen.findByText("Step 6 of 8")).toBeInTheDocument();
    expect(await screen.findByText("0 of 1 resolved")).toBeInTheDocument();
  });

  it("says what each action will do", async () => {
    await show("repo-6");
    await click("What do these actions do?");
    expect(await screen.findByText(/^Leaves this commit out of the branch/)).toBeInTheDocument();
    expect(screen.getByText(/^Puts the branch back as it was before the rebase/)).toBeInTheDocument();
  });

  it("puts files back as before a stash that conflicts", async () => {
    const restore = vi.fn();
    override("undo_restore", restore);
    await show("repo-12");
    expect(await screen.findByText("The stash conflicts with your files")).toBeInTheDocument();
    await click("Abort");
    const [point] = mockRepo("repo-12").undo;
    expect(point?.operation).toBe("stashApply");
    await waitFor(() => expect(restore).toHaveBeenCalledWith(expect.objectContaining({ undoId: point?.id })));
  });

  it("only takes a stash back when nothing else happened since", () => {
    const point = (operation: string, reverts: string | null = null) => ({
      id: operation,
      operation,
      reverts,
    });
    expect(findStashPoint([point("conflictResolve"), point("stashPop")])?.id).toBe("stashPop");
    expect(findStashPoint([point("commit"), point("stashPop")])).toBeNull();
    const undone = [point("undo", "conflictResolve"), point("conflictResolve"), point("stashPop")];
    expect(findStashPoint(undone)?.id).toBe("stashPop");
    expect(findStashPoint([])).toBeNull();
  });
});
