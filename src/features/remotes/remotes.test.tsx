import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { listBranches, toBranches } from "@/ipc/branch";
import { mockRepo } from "@/ipc/mock";
import { serverOf } from "@/ipc/mock/refs";
import { getRemoteRefs, listRemotes, pushRefs } from "@/ipc/remote";
import type { Branch, Remote } from "@/ipc/types";
import { useSettings } from "@/stores/settings";
import { prepare, renderInApp } from "@/test/app";
import { spyOn } from "@/test/spy";
import { openAdd, openPush, push, remove } from "./actions";
import { mockHandlers } from "./mock";
import {
  fullDestination,
  hasPassword,
  isRemoteName,
  maskUrl,
  serverChanges,
  toPushRefs,
  usualPush,
} from "./model";

const repoId = "repo-1";
const current = "refs/heads/feat/rate-limits";
const item = { source: current, name: "feat/rate-limits", destination: "feat/rate-limits" };
const upstream = async () =>
  toBranches(await listBranches(repoId)).find((it) => it.name === "origin/feat/rate-limits") as Branch;
const onServer = () => serverOf(mockRepo(repoId), "origin").get(current);

describe("the refs of a push", () => {
  const seen = "a".repeat(40);
  it("leases only what loses commits, on the commit that was shown", () => {
    const items = [
      { ...item, seen },
      { source: "refs/heads/main", name: "main", destination: "main", seen },
    ];
    const refs = toPushRefs(items, "withLease", (it) => it.source === current);
    expect(refs).toEqual([
      { source: current, destination: current, force: { type: "withLease", expected: seen } },
      { source: "refs/heads/main", destination: "refs/heads/main" },
    ]);
  });

  it("does not force by itself", () => {
    expect(toPushRefs([{ ...item, seen }], "no", () => true)).toEqual([
      { source: current, destination: current },
    ]);
  });

  it("completes the destination by the kind of source", () => {
    expect(fullDestination(item)).toBe(current);
    expect(fullDestination({ source: "refs/tags/v1", name: "v1", destination: "v1" })).toBe("refs/tags/v1");
    expect(fullDestination({ ...item, destination: "refs/for/main" })).toBe("refs/for/main");
  });
});

describe("where a branch is pushed", () => {
  const topic = async () => {
    const [branch] = toBranches(await listBranches(repoId));
    return { ...(branch as Branch), fullName: "refs/heads/topic", name: "topic", shortName: "topic" };
  };
  it("is not the branch it was started from", async () => {
    await prepare();
    const known = { remote: "origin", destination: "refs/heads/topic", isConfigured: false };
    expect(usualPush({ ...(await topic()), upstream: "origin/main" }, "origin", known)).toEqual({
      source: "refs/heads/topic",
      name: "topic",
      destination: "topic",
      startsFollowing: true,
    });
  });

  it("is where git is configured to push it", async () => {
    await prepare();
    const known = { remote: "origin", destination: "refs/heads/review", isConfigured: true };
    const branch = { ...(await topic()), upstream: "origin/review" };
    expect(usualPush(branch, "origin", known)).toMatchObject({ destination: "review" });
    expect(usualPush(branch, "origin", known).startsFollowing).toBeUndefined();
    // That says nothing of another remote.
    expect(usualPush(branch, "fork", known)).toMatchObject({ destination: "topic" });
  });
});

describe("a push that replaces", () => {
  it("lists the commits lost and sends a lease once accepted", async () => {
    await renderInApp(null);
    const calls = spyOn(mockHandlers, "remote_push");
    const seen = (await upstream()).sha;
    const pushing = push(repoId, {
      remote: "origin",
      items: [{ ...item, seen }],
      force: "withLease",
      options: {},
    });
    const dialog = await screen.findByRole("alertdialog", { name: "Replace feat/rate-limits on origin?" });
    expect(dialog).toHaveTextContent("soft-delete projects for thirty days");
    expect(calls).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Replace" }));
    expect(await pushing).toBe(true);
    expect(calls.mock.calls[0]?.[0].refs[0].force).toEqual({ type: "withLease", expected: seen });
    expect(calls.mock.calls[0]?.[0].confirmed).toBe(true);
  });

  it("is refused when someone pushed since, and loses nothing", async () => {
    await renderInApp(null);
    const seen = (await upstream()).sha;
    const theirs = mockRepo(repoId).commits[30]?.oid as string;
    serverOf(mockRepo(repoId), "origin").set(current, theirs);
    const pushing = push(repoId, {
      remote: "origin",
      items: [{ ...item, seen }],
      force: "withLease",
      options: {},
    });
    await userEvent.click(await screen.findByRole("button", { name: "Replace" }));
    expect(await pushing).toBe(false);
    expect(onServer()).toBe(theirs);
  });

  it("asks before a bare force, and only then confirms", async () => {
    await renderInApp(null);
    const { confirmations } = useSettings.getState();
    act(() => useSettings.setState({ confirmations: { ...confirmations, forcePush: false } }));
    const calls = spyOn(mockHandlers, "remote_push");
    const seen = (await upstream()).sha;
    const pushing = push(repoId, {
      remote: "origin",
      items: [{ ...item, seen }],
      force: "yes",
      options: {},
    });
    const dialog = await screen.findByRole("alertdialog");
    expect(calls).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Replace" }));
    expect(await pushing).toBe(true);
    expect(calls.mock.calls[0]?.[0]).toMatchObject({ confirmed: true, refs: [{ force: { type: "yes" } }] });
  });

  it("sends a lease without asking when the settings say so, and confirms it", async () => {
    await renderInApp(null);
    const { confirmations } = useSettings.getState();
    act(() => useSettings.setState({ confirmations: { ...confirmations, forcePush: false } }));
    const calls = spyOn(mockHandlers, "remote_push");
    const seen = (await upstream()).sha;
    const plan = { remote: "origin", items: [{ ...item, seen }], options: {} };
    expect(await push(repoId, { ...plan, force: "withLease" })).toBe(true);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(calls.mock.calls[0]?.[0]).toMatchObject({
      confirmed: true,
      refs: [{ force: { type: "withLease", expected: seen } }],
    });
  });

  it("is refused by the backend without a confirmation", async () => {
    await renderInApp(null);
    const before = onServer();
    const refs = [{ source: null, destination: current }];
    await expect(pushRefs(repoId, "op", "origin", refs)).rejects.toMatchObject({
      kind: "confirmationRequired",
    });
    expect(onServer()).toBe(before);
  });

  it("asks about a bare force whatever the settings, and wants a tick for unseen commits", async () => {
    await renderInApp(null);
    const { confirmations } = useSettings.getState();
    act(() => useSettings.setState({ confirmations: { ...confirmations, forcePush: false } }));
    const calls = spyOn(mockHandlers, "remote_push");
    serverOf(mockRepo(repoId), "origin").set(current, "f".repeat(40));
    const pushing = push(repoId, { remote: "origin", items: [item], force: "yes", options: {} });
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("commits that you never fetched");
    expect(within(dialog).getByRole("button", { name: "Replace" })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(await pushing).toBe(false);
    expect(calls).not.toHaveBeenCalled();
  });
});

describe("the push dialog", () => {
  it("does not push a diverged branch before a choice is made", async () => {
    await renderInApp(null);
    const calls = spyOn(mockHandlers, "remote_push");
    await act(() => openPush(repoId));
    const dialog = await screen.findByRole("dialog", { name: "Push" });
    expect(await within(dialog).findAllByText("origin has 3 commits that you do not have")).not.toHaveLength(
      0,
    );
    expect(within(dialog).getByRole("button", { name: "Push" })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole("radio", { name: /force with lease/ }));
    expect(dialog).toHaveTextContent("--force-with-lease=feat/rate-limits:");
    await userEvent.click(within(dialog).getByRole("button", { name: "Replace" }));
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }),
    );
    expect(calls).not.toHaveBeenCalled();
  });

  it("follows the destination of a branch pushed for the first time", async () => {
    await renderInApp(null);
    const calls = spyOn(mockHandlers, "remote_push");
    await act(() =>
      openPush(repoId, [{ fullName: "refs/heads/fix/session-expiry", name: "fix/session-expiry" }]),
    );
    const dialog = await screen.findByRole("dialog", { name: "Push" });
    expect(await within(dialog).findByText("New on the server")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Push" }));
    expect(await screen.findByText("fix/session-expiry pushed to origin")).toBeInTheDocument();
    expect(calls.mock.calls[0]?.[0]).toMatchObject({
      remote: "origin",
      refs: [{ source: "refs/heads/fix/session-expiry", destination: "refs/heads/fix/session-expiry" }],
      options: { setUpstream: true },
    });
  });
});

describe("remotes", () => {
  it("asks before removing one, and says which branches it leaves alone", async () => {
    await renderInApp(null);
    const [origin] = await listRemotes(repoId);
    const removing = remove(repoId, origin as Remote);
    const dialog = await screen.findByRole("alertdialog", { name: "Remove origin?" });
    expect(dialog).toHaveTextContent("no longer follows origin/develop");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await removing;
    expect(mockRepo(repoId).remotes).toHaveLength(1);
  });

  it("does not write a password in the configuration", async () => {
    await renderInApp(null);
    act(() => void openAdd(repoId));
    await userEvent.type(await screen.findByLabelText("Address"), "https://robin:secret@example.org/a.git");
    expect(screen.getByText(/contains a password/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
    expect(screen.queryByText(/secret/)).not.toBeInTheDocument();
  });

  it("recognises passwords and bad names", () => {
    expect(hasPassword("https://robin@example.org/a.git")).toBe(false);
    expect(hasPassword("git@example.org:a.git")).toBe(false);
    expect(maskUrl("https://robin:secret@example.org/a")).toBe("https://robin:•••@example.org/a");
    expect(["origin", "my-fork", "team/a"].every(isRemoteName)).toBe(true);
    expect(["", "--all", "a b", "a..b", "a:b", "a.lock"].some(isRemoteName)).toBe(false);
  });

  it("says what a fetch would bring", async () => {
    await prepare();
    const { refs } = await getRemoteRefs(repoId, "op", { type: "name", name: "origin" });
    const changes = serverChanges(
      refs,
      "origin",
      toBranches(await listBranches(repoId)),
      mockRepo(repoId).tags,
    );
    expect(changes.map(({ kind, name }) => `${kind} ${name}`)).toEqual([
      "new feat/status-page",
      "movedTag stable",
      "gone renovate/all",
    ]);
  });
});
