import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { mockHandlers as remoteHandlers } from "@/features/remotes/mock";
import { mockRepo } from "@/ipc/mock";
import { addCommit, tipOf as commitTip } from "@/ipc/mock/refs";
import type { Branch } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { useWorkspace } from "@/stores/workspace";
import { prepare, renderApp, renderInApp } from "@/test/app";
import { spyOn } from "@/test/spy";
import { clickInToast } from "@/test/toast";
import { deleteBranches, deleteOnRemote, fastForward, readBranches, rename } from "./actions";
import { mockHandlers } from "./mock";
import { sortBranches, toTree } from "./model";

const repoId = "repo-1";
const find = async (name: string) =>
  (await readBranches(repoId)).find((branch) => branch.name === name) as Branch;
const localNames = () => mockRepo(repoId).branches.local.map((branch) => branch.name);
/** A commit that no other branch or tag has. */
const addOwnCommit = async (name: string) => {
  const repo = mockRepo(repoId);
  const branch = repo.branches.local.find((it) => it.name === name);
  if (!branch) throw new Error(name);
  const commit = addCommit(repo, [branch.tip.oid], "fix: end the session on time");
  branch.tip = commitTip(commit);
  return find(name);
};
const tipOf = (name: string) =>
  mockRepo(repoId).branches.local.find((branch) => branch.name === name)?.tip.oid;

describe("the tree of branches", () => {
  it("makes a folder only for several branches", async () => {
    await prepare();
    const [local] = toTree(sortBranches(await readBranches(repoId), "name"), "folders");
    const labels = local?.children?.map(({ data }) =>
      data.type === "branch" ? data.label : data.type === "folder" ? `${data.name}/` : "",
    );
    expect(labels).toContain("feat/");
    expect(labels).toContain("fix/session-expiry");
    expect(labels).not.toContain("fix/");
  });
});

describe("deleting branches", () => {
  it("runs at once when the commits are elsewhere, and can be undone", async () => {
    await renderInApp(null);
    const before = localNames();
    await act(
      async () =>
        void (await deleteBranches(repoId, [await find("feat/csv-export"), await find("chore/deps")])),
    );
    expect(localNames()).toHaveLength(before.length - 2);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    await clickInToast("Undo");
    await waitFor(() => expect(localNames().sort()).toEqual([...before].sort()));
  });

  it("asks when commits are nowhere else, names them, and keeps the branch if refused", async () => {
    await renderInApp(null);
    const calls = spyOn(mockHandlers, "branch_delete");
    const branch = await addOwnCommit("fix/session-expiry");
    const deleting = deleteBranches(repoId, [branch]);
    const dialog = await screen.findByRole("alertdialog", {
      name: /Delete fix\/session-expiry and its commits/,
    });
    expect(dialog).toHaveTextContent(branch.tip.subject);
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(await deleting).toEqual([]);
    expect(localNames()).toContain("fix/session-expiry");
    expect(calls.mock.calls.map(([args]) => args.force)).toEqual([false]);
  });

  it("deletes them once accepted", async () => {
    await renderInApp(null);
    const deleting = deleteBranches(repoId, [await addOwnCommit("fix/session-expiry")]);
    await userEvent.click(await screen.findByRole("button", { name: "Delete with its commits" }));
    expect(await deleting).toEqual(["fix/session-expiry"]);
    expect(localNames()).not.toContain("fix/session-expiry");
  });

  it("keeps the current branch and those of other worktrees", async () => {
    await renderInApp(null);
    const calls = spyOn(mockHandlers, "branch_delete");
    await act(async () => {
      await deleteBranches(repoId, [await find("feat/rate-limits"), await find("release/4.2")]);
    });
    expect(calls).not.toHaveBeenCalled();
    expect(await screen.findByText("You are on feat/rate-limits")).toBeInTheDocument();
  });
});

describe("deleting on the remote", () => {
  it("asks even without the setting when commits would be lost, and gives a lease", async () => {
    await renderInApp(null);
    const { confirmations } = useSettings.getState();
    act(() => useSettings.setState({ confirmations: { ...confirmations, deleteRemoteBranch: false } }));
    const calls = spyOn(remoteHandlers, "remote_push");
    const branch = await find("origin/feat/rate-limits");
    const deleting = deleteOnRemote(repoId, [branch]);
    const dialog = await screen.findByRole("alertdialog", { name: "Delete feat/rate-limits on origin?" });
    expect(dialog).toHaveTextContent("Undo does not reach the server");
    expect(dialog).toHaveTextContent(/commits? found nowhere else/);
    expect(calls).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete on origin" }));
    expect(await deleting).toBe(true);
    expect(calls.mock.calls[0]?.[0].refs).toEqual([
      {
        source: null,
        destination: "refs/heads/feat/rate-limits",
        force: { type: "withLease", expected: branch.sha },
      },
    ]);
    expect(calls.mock.calls[0]?.[0].confirmed).toBe(true);
  });

  it("wants a tick for the default branch", async () => {
    await renderInApp(null);
    const deleting = deleteOnRemote(repoId, [await find("origin/main")]);
    const button = await screen.findByRole("button", { name: "Delete on origin" });
    expect(button).toBeDisabled();
    await userEvent.click(screen.getByRole("checkbox", { name: /default branch of origin/ }));
    expect(button).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await deleting).toBe(false);
  });
});

describe("renaming on the remote too", () => {
  const renaming = async () => {
    await renderInApp(null);
    const calls = spyOn(remoteHandlers, "remote_push");
    const branch = await find("feat/rate-limits");
    const upstream = await find("origin/feat/rate-limits");
    const done = rename(repoId, branch, "feat/limits", upstream);
    const dialog = await screen.findByRole("alertdialog", { name: "Delete feat/rate-limits on origin?" });
    expect(calls).not.toHaveBeenCalled();
    return { calls, done, dialog };
  };

  it("asks before it deletes the old name there, and only then confirms", async () => {
    const { calls, done, dialog } = await renaming();
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete on origin" }));
    expect(await done).toBe(true);
    expect(calls.mock.calls[0]?.[0].confirmed).toBe(true);
    expect(localNames()).toContain("feat/limits");
  });

  it("renames nothing if the answer is no", async () => {
    const { calls, done, dialog } = await renaming();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(await done).toBe(false);
    expect(calls).not.toHaveBeenCalled();
    expect(localNames()).toContain("feat/rate-limits");
  });
});

describe("catching up without switching", () => {
  it("moves a branch that is only behind", async () => {
    await renderInApp(null);
    const develop = await find("develop");
    const upstream = await find("origin/develop");
    await act(() => fastForward(repoId, [develop]));
    expect(tipOf("develop")).toBe(upstream.sha);
  });

  it("does not move one that has commits of its own, even if the screen is late", async () => {
    await renderInApp(null);
    const calls = spyOn(mockHandlers, "branch_create");
    const branch = await find("feat/audit-log");
    await act(() => fastForward(repoId, [{ ...branch, ahead: 0, behind: 2 }]));
    expect(calls).not.toHaveBeenCalled();
    expect(tipOf("feat/audit-log")).toBe(branch.sha);
  });
});

describe("a new branch from the header", () => {
  const openSwitcher = async () => {
    await renderApp({ tabs: [repoId] });
    await userEvent.click(await screen.findByRole("button", { name: /^Current branch: feat\/rate-limits/ }));
    await screen.findByRole("option", { name: /develop/ });
    return screen.getByRole("combobox");
  };

  it("is created at the current commit with Enter when no branch matches", async () => {
    const calls = spyOn(mockHandlers, "branch_switch");
    const field = await openSwitcher();
    await userEvent.type(field, "my idea");
    expect(await screen.findByRole("option", { name: "Create the branch “my-idea”" })).toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(mockRepo(repoId).summary.branch.name).toBe("my-idea"));
    expect(calls.mock.calls[0]?.[0].target).toEqual({ type: "newBranch", name: "my-idea", start: "HEAD" });
  });

  it("does not hide a branch that matches, nor accept a bad name", async () => {
    const field = await openSwitcher();
    await userEvent.type(field, "devel");
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      expect.stringContaining("develop"),
      "Create the branch “devel”",
    ]);
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent("develop");
    await userEvent.clear(field);
    await userEvent.type(field, "no..good");
    expect(await screen.findByText("No branch matches")).toBeInTheDocument();
  });

  it("can be started from there with all its options", async () => {
    await openSwitcher();
    await userEvent.click(screen.getByRole("button", { name: "New branch from feat/rate-limits…" }));
    expect(await screen.findByRole("dialog", { name: "Create a branch" })).toBeInTheDocument();
    expect(screen.getByLabelText("Start from")).toHaveValue("feat/rate-limits");
  });
});

describe("the list", () => {
  const open = async () => {
    await renderApp({ tabs: [repoId], viewId: "branches" });
    const tree = await screen.findByRole("tree", { name: "Branches" });
    await within(tree).findByRole("treeitem", { name: /^develop/ });
    return tree;
  };
  const selection = () => useWorkspace.getState().selections[`${repoId}/branches`] ?? [];

  it("is used with the keyboard: move, delete, undo", async () => {
    const tree = await open();
    tree.focus();
    await userEvent.keyboard("{Home}{ArrowDown}");
    expect(selection()).toEqual(["refs/heads/chore/deps"]);
    await userEvent.keyboard("{Delete}");
    expect(await screen.findByText("chore/deps deleted")).toBeInTheDocument();
    await waitFor(() => expect(selection()).toEqual([]));
  });

  it("asks what to do with the changes when Enter switches", async () => {
    const tree = await open();
    tree.focus();
    await userEvent.keyboard("{Home}{ArrowDown}{ArrowDown}{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "Your changes are in the way of develop" });
    for (const name of [/Bring my changes along/, /Put them in a stash/, /Discard my changes/]) {
      expect(within(dialog).getByRole("button", { name })).toBeInTheDocument();
    }
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(mockRepo(repoId).summary.branch.name).toBe("feat/rate-limits");
  });
});
