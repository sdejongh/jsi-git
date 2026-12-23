import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { mockHandlers as remoteHandlers } from "@/features/remotes/mock";
import { listTags } from "@/ipc/branch";
import { mockRepo } from "@/ipc/mock";
import { serverOf } from "@/ipc/mock/refs";
import type { Tag } from "@/ipc/types";
import { renderApp, renderInApp } from "@/test/app";
import { spyOn } from "@/test/spy";
import { clickInToast } from "@/test/toast";
import { deleteOnRemote, deleteTags, openMove, openPush } from "./actions";
import { mockHandlers } from "./mock";
import { compareVersions } from "./model";

const repoId = "repo-1";
const names = () => mockRepo(repoId).tags.map((tag) => tag.name);
const find = async (name: string) => (await listTags(repoId)).find((tag) => tag.name === name) as Tag;

describe("versions", () => {
  it("are sorted as numbers, with candidates before the release", () => {
    const sorted = ["v2.0.0", "v1.10.0", "v2.0.0-rc.2", "v1.9.0", "v2.0.0-rc.10"].sort(compareVersions);
    expect(sorted).toEqual(["v1.9.0", "v1.10.0", "v2.0.0-rc.2", "v2.0.0-rc.10", "v2.0.0"]);
  });
});

describe("deleting tags", () => {
  it("can be undone here, all at once", async () => {
    await renderInApp(null);
    const before = names();
    await act(async () => deleteTags(repoId, [await find("stable"), await find("v2.7.0")]));
    expect(names()).toHaveLength(before.length - 2);
    await clickInToast("Undo");
    await waitFor(() => expect(names().sort()).toEqual([...before].sort()));
  });

  it("asks on the remote, about what the server really has", async () => {
    await renderInApp(null);
    const calls = spyOn(remoteHandlers, "remote_push");
    const oid = serverOf(mockRepo(repoId), "origin").get("refs/tags/stable");
    const deleting = deleteOnRemote(repoId, [await find("stable")]);
    const dialog = await screen.findByRole("alertdialog", { name: "Delete the tag stable on origin?" });
    expect(calls).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete on origin" }));
    expect(await deleting).toBe(true);
    expect(calls.mock.calls[0]?.[0].refs).toEqual([
      { source: null, destination: "refs/tags/stable", force: { type: "withLease", expected: oid } },
    ]);
    expect(calls.mock.calls[0]?.[0].confirmed).toBe(true);
    expect(names()).toContain("stable");
  });
});

describe("pushing tags", () => {
  it("proposes the new ones, and asks before it replaces another", async () => {
    await renderInApp(null);
    const calls = spyOn(remoteHandlers, "remote_push");
    await act(() => openPush(repoId));
    const dialog = await screen.findByRole("dialog", { name: "Push tags to origin" });
    const stable = await within(dialog).findByRole("checkbox", { name: "stable" });
    expect(stable).not.toBeChecked();
    expect(within(dialog).getByRole("button", { name: "Push 1 tag" })).toBeEnabled();
    // The keyboard starts in the list, which comes after the answer of the server.
    expect(within(dialog).getByRole("listbox")).toHaveFocus();
    await userEvent.keyboard(" ");
    expect(within(dialog).getByRole("checkbox", { name: "v2.9.0" })).not.toBeChecked();
    await userEvent.keyboard(" ");
    await userEvent.click(stable);
    await userEvent.click(within(dialog).getByRole("button", { name: "Push 2 tags" }));
    const question = await screen.findByRole("alertdialog", { name: "Replace 1 tag on origin?" });
    expect(question).toHaveTextContent("stable");
    await userEvent.click(within(question).getByRole("button", { name: "Cancel" }));
    expect(calls).not.toHaveBeenCalled();
  });

  it("confirms the replacement to the backend once accepted", async () => {
    await renderInApp(null);
    const calls = spyOn(remoteHandlers, "remote_push");
    await act(() => openPush(repoId));
    const dialog = await screen.findByRole("dialog", { name: "Push tags to origin" });
    await userEvent.click(await within(dialog).findByRole("checkbox", { name: "stable" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Push 2 tags" }));
    const question = await screen.findByRole("alertdialog", { name: "Replace 1 tag on origin?" });
    await userEvent.click(within(question).getByRole("button", { name: /Replace/ }));
    await waitFor(() => expect(calls).toHaveBeenCalled());
    expect(calls.mock.calls[0]?.[0].confirmed).toBe(true);
  });
});

describe("moving a tag", () => {
  it("keeps its message and its kind", async () => {
    await renderInApp(null);
    const calls = spyOn(mockHandlers, "tag_create");
    const tag = mockRepo(repoId).tags.find((item) => item.annotation && !item.annotation.isSigned) as Tag;
    act(() => void openMove(repoId, tag));
    const dialog = await screen.findByRole("dialog", { name: `Move ${tag.name}` });
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Move the tag" })).toBeEnabled());
    await userEvent.click(within(dialog).getByRole("button", { name: "Move the tag" }));
    expect(await screen.findByText(`${tag.name} is now on HEAD`)).toBeInTheDocument();
    expect(calls.mock.calls[0]?.[0]).toMatchObject({
      name: tag.name,
      options: { force: true, kind: { type: "annotated", message: expect.stringContaining(tag.subject) } },
    });
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
  });
});

describe("the list", () => {
  it("shows the signature of the selected tag", async () => {
    await renderApp({ tabs: [repoId], viewId: "tags" });
    const list = await screen.findByRole("listbox", { name: "Tags" });
    await userEvent.click(await within(list).findByRole("option", { name: /^v2\.7\.0/ }));
    expect(await screen.findByRole("heading", { name: /signature|Unknown key/i })).toBeInTheDocument();
  });
});
