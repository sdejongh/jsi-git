import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { MergePreview } from "@/bindings/MergePreview";
import { targetMenuEntries } from "@/extensions";
import { dropActionsFor } from "@/extensions/dnd";
import { listBranches, toBranches } from "@/ipc/branch";
import { mockError, mockRepo, overrideMock } from "@/ipc/mock";
import type { Branch } from "@/ipc/types";
import type { Mode } from "@/stores/settings";
import { prepare, renderApp, renderInApp } from "@/test/app";
import { spyOn } from "@/test/spy";
import { merge, openMerge } from "./actions";
import { mockHandlers } from "./mock";
import { canMerge, expect as expectOutcome, initialForm, mergeCommand, toOptions } from "./model";

const repoId = "repo-1";
const branches = async () => toBranches(await listBranches(repoId));
const named = (all: Branch[], name: string) => all.find((branch) => branch.name === name) as Branch;

describe("what a merge would do", () => {
  const preview = (values: Partial<MergePreview>): MergePreview => ({
    relation: "diverged",
    result: "abc",
    conflicts: [],
    conflictingRevision: null,
    ...values,
  });
  const conflicts = [{ path: "a", kind: "bothModified" as const }] as unknown as MergePreview["conflicts"];

  it("refuses what git would refuse", () => {
    const form = initialForm;
    expect(expectOutcome(preview({ relation: "upToDate" }), form, 1)).toBe("upToDate");
    expect(expectOutcome(preview({ relation: "unrelated" }), form, 1)).toBe("unrelated");
    expect(expectOutcome(preview({ conflicts }), form, 2)).toBe("severalConflicts");
    expect(expectOutcome(preview({}), { ...form, how: "forwardOnly" }, 1)).toBe("notForward");
    for (const outcome of ["upToDate", "unrelated", "severalConflicts", "notForward"] as const) {
      expect(canMerge(outcome)).toBe(false);
    }
  });

  it("follows the choices", () => {
    const forward = preview({ relation: "fastForward" });
    expect(expectOutcome(forward, initialForm, 1)).toBe("fastForward");
    expect(expectOutcome(forward, { ...initialForm, how: "commit" }, 1)).toBe("commit");
    expect(expectOutcome(forward, { ...initialForm, how: "squash" }, 1)).toBe("squash");
    expect(expectOutcome(preview({ conflicts }), initialForm, 1)).toBe("conflicts");
  });

  it("never gives a squash what git does not accept with it", () => {
    const options = toOptions({ ...initialForm, how: "squash", message: "x", stopsBeforeCommit: true });
    expect(options).toEqual({ fastForward: "allow", squash: true });
  });

  it("writes the command as someone would", () => {
    const options = toOptions({ ...initialForm, how: "commit", strategy: { favor: "ours" } });
    expect(mergeCommand(["main"], options)).toBe("git merge --no-ff --strategy-option=ours main");
  });
});

describe("the merge dialog", () => {
  it("shows the conflicts before, then leads to them", async () => {
    await renderInApp(null);
    const calls = spyOn(mockHandlers, "merge_run");
    act(() => void openMerge(repoId, ["refs/heads/feat/audit-log"]));
    const dialog = await screen.findByRole("dialog", { name: "Merge into feat/rate-limits" });
    expect(await within(dialog).findByText(/files? will need your decision/)).toBeInTheDocument();
    expect(calls).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Merge and resolve conflicts" }));
    expect(await screen.findByText(/files? to resolve/)).toBeInTheDocument();
    expect(calls.mock.calls[0]?.[0]).toMatchObject({ revisions: ["refs/heads/feat/audit-log"] });
    expect(mockRepo(repoId).summary.operations).not.toHaveLength(0);
  });

  it("cannot merge what is already there", async () => {
    await renderInApp(null);
    act(() => void openMerge(repoId, ["refs/heads/feat/csv-export"]));
    expect(await screen.findByText("feat/rate-limits already has everything")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Merge" })).toBeDisabled();
  });

  it("offers to set local changes aside, and does nothing without an answer", async () => {
    await renderInApp(null);
    const seen: unknown[] = [];
    const restore = overrideMock("merge_run", ({ options }) => {
      seen.push(options.autostash);
      if (!options.autostash) throw mockError("dirtyWorktree", "error: would be overwritten by merge");
      return { outcome: { type: "completed", head: "a" }, autostashConflict: false, output: "" };
    });
    const source = [{ name: "develop", revision: "refs/heads/develop" }];
    const merging = merge(repoId, source, {});
    await userEvent.click(await screen.findByRole("button", { name: /Set them aside and try again/ }));
    await merging;
    expect(seen).toEqual([undefined, true]);
    const again = merge(repoId, source, {});
    await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await again;
    expect(seen).toEqual([undefined, true, undefined]);
    restore();
  });
});

describe("dropping a branch onto another", () => {
  const drops = async (mode: Mode, from: string, to: string) => {
    await prepare({ mode });
    const all = await branches();
    return dropActionsFor(
      { type: "branch", target: { repoId, branch: named(all, from) } },
      { type: "branch", target: { repoId, branch: named(all, to) } },
    ).map((action) => action.id);
  };

  it("proposes what fits the two branches", async () => {
    expect(await drops("visual", "develop", "feat/rate-limits")).toEqual([
      "merge.drop",
      "merge.dropRebaseSwitching",
    ]);
    expect(await drops("visual", "feat/rate-limits", "develop")).toEqual([
      "merge.dropSwitching",
      "merge.dropRebase",
    ]);
    expect(await drops("visual", "feat/rate-limits", "origin/main")).toEqual([
      "merge.dropRebase",
      "remotes.dropPush",
    ]);
    // Checked out in another worktree: it can neither receive nor be rebased here.
    expect(await drops("visual", "feat/rate-limits", "release/4.2")).toEqual(["merge.dropRebase"]);
  });

  it("does nothing outside Visual", async () => {
    expect(await drops("guided", "develop", "feat/rate-limits")).toEqual([]);
    expect(await drops("compact", "develop", "feat/rate-limits")).toEqual([]);
  });

  it("has an equivalent in the menus, which the keyboard opens", async () => {
    await prepare();
    const all = await branches();
    const ids = (name: string) =>
      targetMenuEntries("branch", { repoId, branch: named(all, name) }).flatMap((entry) =>
        "id" in entry ? [entry.id] : [],
      );
    expect(ids("develop")).toEqual(
      expect.arrayContaining([
        "merge.branch",
        "merge.rebaseOnto",
        "merge.into",
        "merge.rebaseThis",
        "remotes.pushBranch",
      ]),
    );
    expect(ids("origin/main")).toEqual(expect.arrayContaining(["remotes.pushHere", "merge.branch"]));
  });
});

describe("the keyboard", { timeout: 30_000 }, () => {
  it("opens the dialog, chooses a branch and merges", async () => {
    await renderApp({ tabs: [repoId] });
    await screen.findByRole("button", { name: /Current branch: feat\/rate-limits/ });
    await userEvent.keyboard("{Control>}{Shift>}m{/Shift}{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Merge into feat/rate-limits" });
    const field = within(dialog).getByRole("combobox", { name: "Choose a branch, a tag or a commit" });
    field.focus();
    await userEvent.keyboard("fix/session{Enter}");
    const button = await within(dialog).findByRole("button", { name: "Merge" });
    await waitFor(() => expect(button).toBeEnabled());
    field.focus();
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByText("fix/session-expiry merged into feat/rate-limits")).toBeInTheDocument();
  });
});
