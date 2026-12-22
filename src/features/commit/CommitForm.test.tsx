import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { redoOperation, runCommand, undoOperation } from "@/extensions";
import { mockRepo, overrideMock } from "@/ipc/mock";
import { getStatus } from "@/ipc/status";
import { useWorkspace } from "@/stores/workspace";
import { prepare, renderApp, type TestOptions } from "@/test/app";
import { commitPreferences, getDraft, updateDraft, useCommitSession, useDrafts } from "./store";

const restores: (() => void)[] = [];
const override = (...args: Parameters<typeof overrideMock>) => restores.push(overrideMock(...args));

beforeAll(async () => {
  await Promise.all([prepare(), import("../changes/ChangesList"), import("./CommitForm")]);
}, 60_000);
beforeEach(() => {
  useDrafts.setState({ drafts: {}, sent: [] });
  useCommitSession.setState({ problems: {}, busy: {}, coAuthorsOpen: {}, optionsOpen: false });
});
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
  act(() => {
    for (const close of document.querySelectorAll<HTMLElement>("li button[aria-label=Close]")) close.click();
  });
});

const show = (options: TestOptions = {}) => renderApp({ viewId: "changes", ...options });
const summary = () => screen.findByRole("textbox", { name: "Summary" });
const button = (name: string | RegExp) => screen.findByRole("button", { name });
async function write(field: HTMLElement, text: string) {
  act(() => field.focus());
  await userEvent.type(field, text, { skipClick: true });
}
const filesOf = async (repoId: string) => (await getStatus(repoId)).files;
const head = (repoId: string) =>
  mockRepo(repoId).commits.find((commit) => commit.refs.some((ref) => ref.isHead));

it("commits what is staged, with the keyboard, and empties the form", async () => {
  await show();
  await write(await summary(), "feat: limits");
  await write(screen.getByRole("textbox", { name: "Description" }), "Why");
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  await waitFor(() => expect(head("repo-1")?.subject).toBe("feat: limits"));
  await waitFor(async () => expect(await summary()).toHaveValue(""));
  const left = await filesOf("repo-1");
  expect(left.some((file) => file.staged !== null)).toBe(false);
  expect(left.length).toBeGreaterThan(0);
});

it("asks for a summary instead of failing", async () => {
  const create = vi.fn();
  override("commit_create", create);
  await show();
  await userEvent.click(await button(/^Commit 4 files/));
  expect(await summary()).toHaveFocus();
  expect(await summary()).toBeInvalid();
  expect(create).not.toHaveBeenCalled();
});

describe("nothing staged", () => {
  it("offers everything at once in Guided", async () => {
    await show({ tabs: ["repo-4"] });
    await write(await summary(), "docs: status");
    await userEvent.click(await button(/^Commit everything/));
    await waitFor(async () => expect(await filesOf("repo-4")).toHaveLength(0));
    expect(head("repo-4")?.subject).toBe("docs: status");
    expect(await screen.findByText("All your work is saved")).toBeInTheDocument();
  });

  it("follows the setting in the other modes", async () => {
    await show({ tabs: ["repo-4"], mode: "compact" });
    await summary();
    expect(await button(/^Commit$/)).toBeDisabled();
    act(() => commitPreferences.set({ whenNothingStaged: "commitAll" }));
    expect(await button(/^Commit everything/)).toBeEnabled();
  });

  it("leaves everything unstaged when the commit fails", async () => {
    await show({ tabs: ["repo-4"] });
    await write(await summary(), "wip");
    await userEvent.click(await button(/^Commit everything/));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await waitFor(async () =>
      expect((await filesOf("repo-4")).every((file) => file.staged === null)).toBe(true),
    );
  });
});

describe("a hook that refuses", () => {
  it("shows what it printed, keeps the message, and offers the ways out", async () => {
    await show();
    await write(await summary(), "wip limits");
    await userEvent.click(await button(/^Commit 4 files/));
    const alert = await screen.findByRole("alert", { name: "A check of the repository refused the commit" });
    expect(alert).toHaveTextContent('The summary starts with "wip"');
    expect(alert.textContent).not.toContain("\u001b");
    expect(await summary()).toHaveValue("wip limits");
    await userEvent.click(within(alert).getByRole("button", { name: /Commit without the check/ }));
    await waitFor(() => expect(head("repo-1")?.subject).toBe("wip limits"));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    // Only for that time.
    expect(getDraft("repo-1").noVerify).toBe(false);
  });
});

describe("drafts", () => {
  it("keeps one for each repository, on the disk too", async () => {
    await show({ tabs: ["repo-1", "repo-8"] });
    await write(await summary(), "half written");
    act(() => useWorkspace.setState({ activeTab: "repo-8" }));
    await waitFor(async () => expect(await summary()).toHaveValue(""));
    act(() => useWorkspace.setState({ activeTab: "repo-1" }));
    await waitFor(async () => expect(await summary()).toHaveValue("half written"));
    expect(localStorage.getItem("commit-drafts")).toContain("half written");
  });

  it("comes back after amending is given up", async () => {
    await show();
    await write(await summary(), "half written");
    await act(() => runCommand("commit.amend"));
    expect(await screen.findByText("You are changing the last commit")).toBeInTheDocument();
    await waitFor(async () => expect(await summary()).toHaveValue(head("repo-1")?.subject));
    await userEvent.click(await button("Go back to a new commit"));
    await waitFor(async () => expect(await summary()).toHaveValue("half written"));
  });
});

it("amends the last commit, and can undo it", async () => {
  await show({ tabs: ["repo-4"] });
  const before = mockRepo("repo-4").commits.length;
  await summary();
  await act(() => runCommand("commit.amend"));
  await waitFor(async () => expect(await summary()).toHaveValue(head("repo-4")?.subject));
  fireEvent.change(await summary(), { target: { value: "better words" } });
  await userEvent.click(await button(/^Replace the message/));
  await waitFor(() => expect(head("repo-4")?.subject).toBe("better words"));
  expect(mockRepo("repo-4").commits).toHaveLength(before);
  await waitFor(() =>
    expect(screen.getAllByRole("button", { name: "Undo" }).some((item) => item.closest("li"))).toBe(true),
  );
});

describe("undoing a commit", () => {
  async function commit(text: string) {
    await write(await summary(), text);
    await write(screen.getByRole("textbox", { name: "Description" }), "Why");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(head("repo-1")?.subject).toBe(text));
    await waitFor(async () => expect(await summary()).toHaveValue(""));
  }

  it("gives the message and the options back, and redo takes them again", async () => {
    await show();
    await summary();
    act(() => updateDraft("repo-1", { signoff: true }));
    await commit("feat: limits");
    expect(getDraft("repo-1").signoff).toBeNull();
    await act(() => undoOperation("repo-1"));
    await waitFor(async () => expect(await summary()).toHaveValue("feat: limits"));
    expect(getDraft("repo-1")).toMatchObject({ description: "Why", signoff: true });
    await act(() => redoOperation("repo-1"));
    await waitFor(async () => expect(await summary()).toHaveValue(""));
    expect(head("repo-1")?.subject).toBe("feat: limits");
  });

  it("leaves another message that was started", async () => {
    await show();
    await commit("feat: limits");
    await write(await summary(), "fix: another");
    await act(() => undoOperation("repo-1"));
    expect(head("repo-1")?.subject).not.toBe("feat: limits");
    expect(await summary()).toHaveValue("fix: another");
  });

  it("goes back to changing the last commit", async () => {
    await show({ tabs: ["repo-4"] });
    await summary();
    await act(() => runCommand("commit.amend"));
    await waitFor(async () => expect(await summary()).toHaveValue(head("repo-4")?.subject));
    fireEvent.change(await summary(), { target: { value: "better words" } });
    await userEvent.click(await button(/^Replace the message/));
    await waitFor(() => expect(head("repo-4")?.subject).toBe("better words"));
    await waitFor(async () => expect(await summary()).toHaveValue(""));
    await act(() => undoOperation("repo-4"));
    await waitFor(async () => expect(await summary()).toHaveValue("better words"));
    expect(screen.getByText("You are changing the last commit")).toBeInTheDocument();
  });

  it("says first that the commit is on the remote, and stops offering it in the message", async () => {
    await show({ tabs: ["repo-4"] });
    const offers = () =>
      screen.queryAllByRole("button", { name: "Undo" }).filter((item) => item.closest("li"));
    await write(await summary(), "docs: status");
    await userEvent.click(await button(/^Commit everything/));
    await waitFor(() => expect(offers()).toHaveLength(1));
    await act(() => runCommand("shell.push"));
    await waitFor(() => expect(offers()).toHaveLength(0));
    void undoOperation("repo-4");
    const dialog = await screen.findByRole("alertdialog", { name: "Already on origin/feat/initial-app" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(head("repo-4")?.subject).toBe("docs: status");
    void undoOperation("repo-4");
    await userEvent.click(await button("Undo here anyway"));
    await waitFor(() => expect(head("repo-4")?.subject).not.toBe("docs: status"));
  });
});

it("prepares the correction of an older commit without asking for a message", async () => {
  const fixup = vi.fn((_: unknown) => ({ oid: "a".repeat(40), summary: "fixup! x", hookOutput: "" }));
  override("commit_fixup", fixup);
  await show();
  await summary();
  const { startCorrection } = await import("./aim");
  const target = mockRepo("repo-1").commits[4];
  await act(() => startCorrection("repo-1", { oid: target?.oid ?? "", subject: target?.subject ?? "" }));
  await userEvent.click(await button(/^Save the correction/));
  await waitFor(() => expect(fixup).toHaveBeenCalled());
  expect(fixup.mock.calls[0]?.[0]).toMatchObject({ target: target?.oid, kind: { type: "fixup" } });
});

describe("who commits", () => {
  it("asks for the name and address in place, then goes on", async () => {
    await show({ tabs: ["repo-7"] });
    const form = await screen.findByRole("form", { name: "Who is committing?" });
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(within(form).getByText("Write the name to show on your commits.")).toBeInTheDocument();
    await write(within(form).getByRole("textbox", { name: "Name" }), "Zoé Petit");
    await write(within(form).getByRole("textbox", { name: "Email address" }), "zoe@example.org");
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(form).not.toBeInTheDocument());
  });
});

describe("operations in progress", () => {
  it("uses the message git prepared for a merge, and waits for the conflicts", async () => {
    await show({ tabs: ["repo-2"] });
    await waitFor(async () => expect((await summary()).getAttribute("value")).toMatch(/^Merge branch/));
    expect(await button(/^Finish and commit/)).toBeDisabled();
  });

  it("steps back during a rebase stopped by conflicts", async () => {
    await show({ tabs: ["repo-6"] });
    expect(await screen.findByText(/Resolve the conflicts, then use/)).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Summary" })).not.toBeInTheDocument();
  });
});

it("pushes with the push of the header", async () => {
  const push = vi.fn();
  override("remote_push", push);
  await show();
  await write(await summary(), "feat: pushed");
  await userEvent.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}");
  await waitFor(() => expect(head("repo-1")?.subject).toBe("feat: pushed"));
  await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
});
