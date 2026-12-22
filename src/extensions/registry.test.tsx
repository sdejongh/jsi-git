import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitError } from "@/ipc/errors";
import { changed, overrideMock } from "@/ipc/mock";
import { invalidateRepo, queryClient, repoKey, watchRepositories } from "@/ipc/queries";
import { getRepositoryInfo } from "@/ipc/repo";
import type { Branch } from "@/ipc/types";
import { useOperations } from "@/stores/operations";
import { prepare, renderInApp } from "@/test/app";
import { availableCommands, getAppContext, runCommand, runOperation } from "./actions";
import { dropActionsFor } from "./dnd";
import { buildRegistry, findConflicts, getRegistry, setRegistry } from "./registry";
import { targetMenuEntries } from "./targets";
import { defineDropAction, defineFeature, type RepoCommand } from "./types";

const command = (id: string, extra: Partial<RepoCommand> = {}): RepoCommand => ({
  id,
  scope: "repo",
  title: "shell:settings",
  run: () => {},
  ...extra,
});

const branch = (name: string) => ({ name, current: name === "main" }) as Branch;

const merge = defineDropAction({
  id: "test.merge",
  source: "branch",
  target: "branch",
  title: "shell:settings",
  modes: ["visual"],
  when: (source, target) => source.branch.name !== target.branch.name,
  run: () => {},
});

describe("registry", () => {
  let original = getRegistry();
  beforeEach(async () => {
    await prepare({ mode: "visual" });
    original = getRegistry();
  });
  afterEach(() => setRegistry(original));

  it("sorts menu entries by group, then by order, across features", () => {
    const entry = (id: string, group: "open" | "danger", order: number) => ({
      id,
      group,
      order,
      title: "shell:settings" as const,
      run: () => {},
    });
    setRegistry(
      buildRegistry([
        defineFeature({
          id: "a",
          menus: { branch: [entry("delete", "danger", 1), entry("second", "open", 2)] },
        }),
        defineFeature({ id: "b", menus: { branch: [entry("first", "open", 1)] } }),
      ]),
    );
    const entries = targetMenuEntries("branch", { repoId: "repo-1", branch: branch("main") });
    expect(entries.map((item) => item.id)).toEqual(["first", "second", "before-danger", "delete"]);
  });

  it("reports duplicate ids and shortcuts, but allows the same shortcut in two views", () => {
    const shortcut = "mod+x";
    const problems = findConflicts([
      defineFeature({
        id: "a",
        commands: [command("same", { shortcut }), command("a.v", { shortcut, view: "history" })],
      }),
      defineFeature({ id: "b", commands: [command("same"), command("b.v", { shortcut, view: "changes" })] }),
    ]);
    expect(problems).toEqual(['command "same" is declared by both a and b']);
  });

  it("offers a drop action only where it applies", () => {
    setRegistry(buildRegistry([defineFeature({ id: "a", dropActions: [merge] })]));
    const at = (name: string) => ({
      type: "branch" as const,
      target: { repoId: "repo-1", branch: branch(name) },
    });
    expect(dropActionsFor(at("feat"), at("main")).map((action) => action.id)).toEqual(["test.merge"]);
    expect(dropActionsFor(at("main"), at("main"))).toEqual([]);
  });

  it("limits a drop action to its modes", async () => {
    await prepare({ mode: "guided" });
    setRegistry(buildRegistry([defineFeature({ id: "a", dropActions: [merge] })]));
    const target = { type: "branch" as const, target: { repoId: "repo-1", branch: branch("main") } };
    const source = { type: "branch" as const, target: { repoId: "repo-1", branch: branch("feat") } };
    expect(dropActionsFor(source, target)).toEqual([]);
  });

  it("runs a command by id with the active repository, and hides it when it does not apply", async () => {
    const run = vi.fn();
    setRegistry(
      buildRegistry([
        defineFeature({
          id: "a",
          commands: [command("a.run", { run }), command("a.never", { when: () => false })],
        }),
      ]),
    );
    expect(availableCommands().map((item) => item.id)).toEqual(["a.run"]);
    await runCommand("a.run");
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ repo: expect.objectContaining({ id: "repo-1" }) }),
    );
    await runCommand("absent");
  });

  it("knows the view on screen", () => {
    expect(getAppContext()).toMatchObject({ mode: "visual", viewId: "history" });
  });
});

describe("runOperation", () => {
  it("reports success and offers Undo when a restore point exists", async () => {
    await renderInApp(null);
    const undo = vi.fn(() => ({ type: "done", redo: null }));
    overrideMock("undo_undo", undo);
    const result = await runOperation({
      repoId: "repo-1",
      title: "Resetting",
      run: async () => 42,
      success: "Branch reset",
      undoable: true,
    });
    expect(result).toBe(42);
    expect(await screen.findByText("Branch reset")).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "Undo" });
    // Radix ignores clicks in the toast area until the first toast has registered, one render later.
    await vi.waitFor(
      () => expect(button.closest("[role=region]")).not.toHaveStyle({ pointerEvents: "none" }),
      {
        timeout: 100,
        interval: 1,
      },
    );
    await userEvent.click(button);
    await vi.waitFor(() => expect(undo).toHaveBeenCalled());
  });

  it("explains a failure and resolves with undefined", async () => {
    await renderInApp(null);
    const failing = runOperation({
      repoId: "repo-1",
      title: "Pushing",
      run: () => Promise.reject(new GitError({ kind: "nonFastForward", message: "rejected" })),
    });
    expect(await failing).toBeUndefined();
    expect(await screen.findByText("The remote has commits you don’t have")).toBeInTheDocument();
    expect(useOperations.getState().operations[0]).toMatchObject({ title: "Pushing", status: "failed" });
  });

  it("offers the fix a feature declares for the error", async () => {
    await renderInApp(null);
    const original = getRegistry();
    const run = vi.fn();
    setRegistry(
      buildRegistry([
        defineFeature({
          id: "a",
          errorFixes: [{ id: "a.fix", kind: "dirtyWorktree", title: "shell:tabs.reopen", run }],
        }),
      ]),
    );
    await runOperation({
      repoId: "repo-1",
      title: "Switching",
      run: () => Promise.reject({ kind: "dirtyWorktree", message: "dirty" }),
    });
    await userEvent.click(await screen.findByRole("button", { name: "Reopen closed tab" }));
    expect(run).toHaveBeenCalled();
    setRegistry(original);
  });

  it("stays silent when the user cancels", async () => {
    await renderInApp(null);
    await runOperation({
      repoId: "repo-1",
      title: "Cancelled fetch",
      run: () => Promise.reject({ kind: "cancelled", message: "" }),
    });
    expect(useOperations.getState().operations[0]?.status).toBe("cancelled");
    expect(screen.queryByText("Cancelled")).not.toBeInTheDocument();
  });
});

describe("queries", () => {
  it("are refreshed by repo:changed, for the scopes it names only", async () => {
    await prepare();
    const stop = watchRepositories();
    const config = repoKey("repo-1", "config", "details");
    const status = repoKey("repo-1", "status", "entries");
    await queryClient.prefetchQuery({ queryKey: config, queryFn: () => getRepositoryInfo("repo-1") });
    queryClient.setQueryData(status, []);
    await vi.waitFor(() => {
      changed("repo-1", "status");
      expect(queryClient.getQueryState(status)?.isInvalidated).toBe(true);
    });
    expect(queryClient.getQueryState(config)?.isInvalidated).toBe(false);
    invalidateRepo("repo-1", ["config"]);
    expect(queryClient.getQueryState(config)?.isInvalidated).toBe(true);
    stop();
  });
});
