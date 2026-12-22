import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Worktree } from "@/bindings/Worktree";
import { mockRepo } from "@/ipc/mock";
import { listWorktrees } from "@/ipc/worktree";
import { renderApp, renderInApp } from "@/test/app";
import { spyOn } from "@/test/spy";
import { clickInToast } from "@/test/toast";
import { openAdd, prune, remove } from "./actions";
import { mockHandlers } from "./mock";
import { needsForce, proposePath } from "./model";

const repoId = "repo-1";
const all = () => listWorktrees(repoId);
const ending = async (suffix: string) => (await all()).find(({ path }) => path.endsWith(suffix)) as Worktree;
const paths = async () => (await all()).map(({ path }) => path);

describe("the folder proposed", () => {
  it("is next to the project, and is a valid name everywhere", () => {
    expect(proposePath("/home/me/app", "feat/new page")).toBe("/home/me/app-feat-new-page");
    expect(proposePath("/srv/app.git", "main")).toBe("/srv/app-main");
    expect(proposePath("C:\\code\\app", 'fix: "it"')).toBe("C:\\code\\app-fix-it");
    expect(proposePath("/home/me/app", "")).toBe("/home/me/app");
  });

  it("needs force for work, not for ignored files", () => {
    const none = { changed: [], untracked: [], ignored: [], onlyHere: 0 };
    expect(needsForce({ ...none, ignored: ["target/"], onlyHere: 1 })).toBe(false);
    expect(needsForce({ ...none, untracked: ["a"] })).toBe(true);
  });
});

describe("removing a worktree", () => {
  it("lists what would be lost, and does nothing when the user gives up", async () => {
    await renderInApp(null);
    const calls = spyOn(mockHandlers, "worktree_remove");
    const changed = (await all()).find(({ isMain, branch }) => !isMain && branch !== null) as Worktree;
    const before = await paths();
    const removing = remove(repoId, changed);
    const dialog = await screen.findByRole("alertdialog");
    for (const lost of ["src/limits.rs", "notes/", ".env"]) {
      expect(within(dialog).getByText(lost)).toBeInTheDocument();
    }
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await removing;
    expect(calls).not.toHaveBeenCalled();
    expect(await paths()).toEqual(before);

    const again = remove(repoId, changed);
    const second = await screen.findByRole("alertdialog");
    await userEvent.click(within(second).getByRole("button", { name: "Remove the worktree" }));
    await again;
    expect(calls.mock.calls[0]?.[0]).toMatchObject({ confirmed: true, options: { force: true } });
    expect(await paths()).not.toContain(changed.path);
  });

  it("does not ask for a clean one, and can add it again", async () => {
    await renderInApp(null);
    const path = `${mockRepo(repoId).repo.path}-clean`;
    act(() => void openAdd(repoId));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("radio", { name: /^A new branch\s*It starts/ }));
    await userEvent.type(within(dialog).getByLabelText(/Name of the branch/), "clean");
    await waitFor(() => expect(within(dialog).getByLabelText(/^Folder/)).toHaveValue(path));
    await userEvent.click(within(dialog).getByRole("checkbox", { name: /Open it in a tab/ }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(async () => expect(await paths()).toContain(path));
    await act(async () => remove(repoId, await ending("-clean")));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(await paths()).not.toContain(path);
    await clickInToast("Undo");
    await waitFor(async () => expect(await paths()).toContain(path));
  });
});

describe("the list", () => {
  it("says what is locked or gone, and forgets what is gone", async () => {
    await renderApp({ viewId: "worktrees" });
    const list = await screen.findByRole("listbox", { name: /worktrees/i });
    expect(within(list).getByRole("option", { name: /-bench.*locked/i })).toBeInTheDocument();
    const gone = within(list).getByRole("option", { name: /-old/ });
    expect(gone).toBeInTheDocument();
    const pruning = prune(repoId);
    const dialog = await screen.findByRole("alertdialog", { name: "Forget 1 missing worktree?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Forget" }));
    await act(() => pruning);
    await waitFor(() => expect(gone).not.toBeInTheDocument());
  });
});
