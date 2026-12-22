/** The actions of the history on the mock repository: what they ask first, and what they make. */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { openDialog } from "@/components";
import type { CommitTarget } from "@/extensions";
import { undoOperation } from "@/extensions";
import { applyOrAsk } from "@/features/pick/actions";
import { deleteEntry } from "@/features/recovery/actions";
import { ExpireDialog } from "@/features/recovery/ExpireDialog";
import { ResetDialog } from "@/features/reset/ResetDialog";
import { drop, reword } from "@/features/rewrite-commits/actions";
import { mockRepo } from "@/ipc/mock";
import { renderInApp } from "@/test/app";
import { ancestors, headOid, openRepo, resolve } from "./mock";

const repoId = "repo-1";
const commits = () => mockRepo(repoId).commits;
const subjects = () => commits().map(({ subject }) => subject);
const target = (index: number): CommitTarget => {
  const { oid, subject, parents } = commits()[index] as ReturnType<typeof commits>[number];
  return { sha: oid, subject, parents };
};
const open = () => renderInApp(<div />, { tabs: [repoId] });
/** The commits of the branch that no server has are the first ones. */
const isOwn = (index: number) => index < mockRepo(repoId).summary.branch.ahead;

describe("dropping a commit", () => {
  it("runs at once on local commits, and is undone", async () => {
    await open();
    const [first] = subjects();
    const head = commits()[0]?.oid;
    expect(isOwn(0)).toBe(true);
    void drop(repoId, [target(0)]);
    expect(await screen.findByText("Commit removed from the branch, by a rebase")).toBeInTheDocument();
    expect(subjects()[0]).not.toBe(first);
    await act(() => undoOperation(repoId));
    await waitFor(() => expect(commits()[0]?.oid).toBe(head));
  });

  it("asks when a server has the commits, and Escape changes nothing", async () => {
    await open();
    const before = subjects();
    const repo = openRepo(repoId);
    const branch = ancestors(repo, [headOid(repo)]);
    const server = ancestors(repo, [resolve(repo, "origin/main").oid]);
    const index = commits().findIndex(
      ({ oid, parents }) => branch.has(oid) && server.has(oid) && parents.length === 1,
    );
    void drop(repoId, [target(index)]);
    expect(await screen.findByRole("dialog", { name: /already on a server/ })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(subjects()).toEqual(before);
  });
});

describe("rewording a commit", () => {
  it("proposes the message, and keeps the other commits", async () => {
    await open();
    const [first, second] = subjects();
    void reword(repoId, target(1));
    const field = await screen.findByRole("textbox");
    expect((field as HTMLTextAreaElement).value.split("\n")[0]).toBe(second);
    await userEvent.clear(field);
    expect(screen.getByRole("button", { name: "Change the message" })).toBeDisabled();
    await userEvent.type(field, "fix: said better");
    await userEvent.click(screen.getByRole("button", { name: "Change the message" }));
    await screen.findByText("Message changed, by a rebase");
    expect(subjects().slice(0, 2)).toEqual([first, "fix: said better"]);
  });
});

describe("copying a merge", () => {
  it("waits for the choice of what it is compared to", async () => {
    await open();
    const index = commits().findIndex(({ parents }) => parents.length > 1);
    void applyOrAsk(repoId, "pick", [target(index)]);
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Copy the commit" });
    expect(confirm).toBeDisabled();
    await userEvent.click(within(dialog).getByRole("radio", { name: /The branch that received the merge/ }));
    expect(confirm).toBeEnabled();
  });
});

describe("a reset that discards changes", () => {
  it("counts them on the button, and lists them", async () => {
    await open();
    act(() => void openDialog(<ResetDialog repoId={repoId} revision={target(3).sha} />));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("button", { name: /Discard/ })).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("radio", { name: /Make everything as in this commit/ }));
    const lost = mockRepo(repoId).files.filter(({ kind }) => kind === "tracked").length;
    expect(
      await within(dialog).findByRole("button", { name: `Discard ${lost} changed files and move` }),
    ).toBeInTheDocument();
  });
});

describe("forgetting past positions", () => {
  it("names the one that goes", async () => {
    await open();
    const entry = { index: 2, oid: "a".repeat(40), words: "Commit made", subject: "feat: x" };
    act(() => void deleteEntry(repoId, null, entry as unknown as Parameters<typeof deleteEntry>[2]));
    const dialog = await screen.findByRole("alertdialog", { name: "Forget this position?" });
    expect(within(dialog).getByText("Commit made")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Forget the position" })).toBeInTheDocument();
  });

  it("needs a tick before forgetting many", async () => {
    await open();
    act(() => void openDialog(<ExpireDialog repoId={repoId} reference={null} />));
    const dialog = await screen.findByRole("alertdialog");
    const confirm = within(dialog).getByRole("button", { name: "Forget them for good" });
    expect(confirm).toBeDisabled();
    const boxes = within(dialog).getAllByRole("checkbox");
    await userEvent.click(boxes.at(-1) as HTMLElement);
    expect(confirm).toBeEnabled();
  });
});
