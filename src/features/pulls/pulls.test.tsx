import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { FileDiff } from "@/bindings/FileDiff";
import { mockHandlers } from "@/features/forge/mock";
import { renderApp } from "@/test/app";
import { spyOn } from "@/test/spy";
import { allowedMethods, anchorOf, linesAt, localBranchName, timeline, titleOf } from "./model";

const user = userEvent.setup();

describe("the line of a comment", () => {
  const line = (kind: string, oldLine: number | null, newLine: number | null) => ({ kind, oldLine, newLine });
  const diff = {
    content: {
      type: "text",
      hunks: [{ lines: [line("context", 1, 1), line("removed", 2, null), line("added", null, 2)] }],
    },
  } as unknown as FileDiff;

  it("has both numbers only when it did not change", () => {
    expect(linesAt(diff, { side: "new", line: 1 })).toEqual({ oldLine: 1, newLine: 1 });
    expect(linesAt(diff, { side: "old", line: 2 })).toEqual({ oldLine: 2, newLine: null });
    expect(linesAt(diff, { side: "new", line: 2 })).toEqual({ oldLine: null, newLine: 2 });
    expect(linesAt(diff, { side: "new", line: 40 })).toBeNull();
    expect(anchorOf({ oldLine: 2, newLine: null })).toBe("old:2");
    expect(anchorOf({ oldLine: 1, newLine: 3 })).toBe("new:3");
  });
});

describe("names", () => {
  it("come from the branch", () => {
    expect(titleOf("fix/login-page_again")).toBe("Login page again");
    expect(localBranchName(12, "feat/a")).toBe("pr/12-feat-a");
  });
  it("keep the methods that the repository allows", () => {
    expect(allowedMethods(["merge", "squash", "rebase"], ["squash"])).toEqual(["squash"]);
    expect(allowedMethods(["merge", "squash"], [])).toEqual(["merge", "squash"]);
  });
  it("leave out the reviews that say nothing", () => {
    const review = { id: "1", author: null, body: "", submittedAt: null };
    expect(timeline([], [{ ...review, state: "commented" }])).toEqual([]);
    expect(timeline([], [{ ...review, state: "approved" }])).toHaveLength(1);
  });
});

async function show(name: RegExp) {
  const list = await screen.findByRole("listbox", { name: /requests/ });
  await user.click(await within(list).findByRole("option", { name }));
}

describe("a pull request", () => {
  it("is discussed: comments, answers and settled discussions", async () => {
    await renderApp({ account: "github", viewId: "pulls" });
    await show(/Export the invoices/);
    expect(await screen.findByText("Could this name say what it holds?")).toBeVisible();
    // What is settled is folded.
    expect(screen.queryByText("There is a word missing here.")).toBeNull();
    // Without a layout, the separator of the panels would take the focus of a click.
    fireEvent.change(screen.getByRole("textbox", { name: "Comment" }), { target: { value: "Thanks!" } });
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Thanks!")).toBeVisible();
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Comment" })).toHaveValue(""));
    await user.click(screen.getByRole("button", { name: "Resolve" }));
    await waitFor(() => expect(screen.queryByText("Could this name say what it holds?")).toBeNull());
  });

  it("is merged only after a dialog that says what happens", async () => {
    await renderApp({ account: "github", viewId: "pulls" });
    const merges = spyOn(mockHandlers, "forge_merge_pull");
    await show(/Export the invoices/);
    await user.click(await screen.findByRole("button", { name: "Merge…" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Merge #42?" }));
    expect(dialog.getByText(/This cannot be undone from here/)).toBeVisible();
    await user.click(dialog.getByRole("radio", { name: /Squash/ }));
    expect(merges).not.toHaveBeenCalled();
    await user.click(dialog.getByRole("button", { name: "Merge" }));
    expect(await screen.findByText("#42 is merged")).toBeInTheDocument();
    const { confirmed, options } = merges.mock.calls[0]?.[0] ?? {};
    expect(confirmed).toBe(true);
    expect(options).toMatchObject({ method: "squash", deleteBranch: false });
    expect(options.expectedHeadSha).toMatch(/^[0-9a-f]{40}$/);
  });

  it("asks for changes only with a reason", async () => {
    await renderApp({ account: "github", viewId: "pulls" });
    await show(/Export the invoices/);
    await user.click(await screen.findByRole("button", { name: "Review" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Review #42" }));
    await user.click(dialog.getByRole("radio", { name: /Request changes/ }));
    expect(dialog.getByRole("button", { name: "Request changes" })).toBeDisabled();
    await user.type(dialog.getByRole("textbox"), "Tokyo again");
    await user.click(dialog.getByRole("button", { name: "Request changes" }));
    expect(await screen.findByText("Tokyo again")).toBeInTheDocument();
  });

  it("is a merge request on GitLab, with its own sign", async () => {
    await renderApp({ account: "gitlab", viewId: "pulls" });
    expect(await screen.findByRole("heading", { name: "Merge requests" })).toBeVisible();
    expect(await screen.findByRole("button", { name: "Merge requests" })).toBeVisible();
    expect(await screen.findByText("!42")).toBeVisible();
  });

  it("does not offer what the platform cannot do", async () => {
    await renderApp({ account: "forgejo", viewId: "pulls" });
    await show(/Export the invoices/);
    expect(await screen.findByText("Could this name say what it holds?")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Resolve" })).toBeNull();
  });
});

it("says what is missing without an account", async () => {
  await renderApp({ viewId: "pulls" });
  expect(await screen.findByText("No account for git.example.org")).toBeVisible();
  expect(screen.getByRole("button", { name: "Add an account" })).toBeVisible();
});

it("uses the account added from there for this repository, whatever the name of its server", async () => {
  const links = spyOn(mockHandlers, "forge_link_host");
  await renderApp({ viewId: "pulls" });
  await user.click(await screen.findByRole("button", { name: "Add an account" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Add an account" }));
  await user.click(dialog.getByRole("radio", { name: "Gitea" }));
  // The remote is on git.example.org, which is only another name of this server.
  await user.clear(dialog.getByLabelText("Address"));
  await user.type(dialog.getByLabelText("Address"), "code.example.org");
  await user.type(dialog.getByLabelText("Access token"), "good");
  await user.click(dialog.getByRole("button", { name: "Add the account" }));
  await waitFor(() => expect(links).toHaveBeenCalled());
  expect(links.mock.calls[0]?.[0]).toMatchObject({ host: "git.example.org" });
  await waitFor(() => expect(screen.queryByText("No account for git.example.org")).toBeNull());
});
