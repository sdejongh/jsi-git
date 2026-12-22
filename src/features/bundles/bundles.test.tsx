import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { PickableRef } from "@/components/refs";
import { mockRepo } from "@/ipc/mock";
import { renderApp, renderInApp } from "@/test/app";
import { spyOn } from "@/test/spy";
import { create, createCommand } from "./actions";
import { mockHandlers } from "./mock";
import { branchToCheckOut, incomingOf, refspecOf } from "./model";

const repoId = "repo-1";
const own = (fullName: string, oid: string) => ({ fullName, oid }) as PickableRef;

describe("what a bundle brings", () => {
  const heads = [
    { oid: "1", name: "HEAD" },
    { oid: "1", name: "refs/heads/main" },
    { oid: "2", name: "refs/heads/feat/x" },
    { oid: "3", name: "refs/remotes/origin/HEAD" },
    { oid: "3", name: "refs/remotes/origin/dev" },
    { oid: "4", name: "refs/tags/v1" },
    { oid: "5", name: "refs/stash" },
  ];

  it("never goes over something else by default", () => {
    const refs = [own("refs/heads/main", "9"), own("refs/tags/v1", "4")];
    const found = incomingOf(heads, refs).map(({ label, name, isHere }) => [label, name, isHere]);
    expect(found).toEqual([
      ["main", "bundle/main", false],
      ["feat/x", "feat/x", false],
      ["origin/dev", "bundle/origin/dev", false],
      ["v1", "v1", true],
    ]);
  });

  it("goes to branches, and tags to tags", () => {
    const [main, , dev, tag] = incomingOf(heads, []);
    if (!main || !dev || !tag) throw new Error("missing");
    expect(refspecOf(main, "copy", true)).toEqual({
      source: "refs/heads/main",
      destination: "refs/heads/copy",
      force: true,
    });
    expect(refspecOf(dev, "dev", false).destination).toBe("refs/heads/dev");
    expect(refspecOf(tag, "v1", false).destination).toBe("refs/tags/v1");
  });

  it("names a branch to check out when the bundle has no HEAD", () => {
    expect(branchToCheckOut(heads)).toBeNull();
    expect(branchToCheckOut(heads.slice(1))).toBe("main");
    expect(branchToCheckOut([{ oid: "2", name: "refs/heads/feat/x" }])).toBe("feat/x");
    expect(branchToCheckOut([{ oid: "4", name: "refs/tags/v1" }])).toBeNull();
  });
});

describe("creating", () => {
  it("shows the command", () => {
    const content = { include: ["HEAD", "refs/heads/main"], exclude: ["refs/tags/v1"], since: "2026-01-02" };
    expect(createCommand("/tmp/a b.bundle", content)).toBe(
      "git bundle create '/tmp/a b.bundle' --since=2026-01-02 HEAD main ^v1",
    );
  });

  it("asks before replacing a file", async () => {
    await renderInApp(null);
    const file = "/home/robin/replaced.bundle";
    await act(async () => void (await create(repoId, file, { all: true })));
    const calls = spyOn(mockHandlers, "bundle_create");
    const again = create(repoId, file, { all: true });
    const dialog = await screen.findByRole("alertdialog", { name: "Replace replaced.bundle?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Replace the file" }));
    expect(await again).toBe(true);
    expect(calls.mock.calls.map(([args]) => args.confirmed)).toEqual([false, true]);
  });
});

describe("reading", () => {
  it("brings branches under a free name", async () => {
    await renderApp({ viewId: "bundles" });
    await userEvent.click(await screen.findByRole("tab", { name: "Read" }));
    await userEvent.type(screen.getByLabelText(/^File/), "/home/robin/received.bundle");
    await userEvent.click(screen.getByRole("button", { name: "Read it" }));
    expect(await screen.findByText(/The bundle is valid/)).toBeInTheDocument();
    expect(screen.getByLabelText("Name here of main")).toHaveValue("bundle/main");
    await userEvent.click(screen.getByRole("button", { name: "Bring them here" }));
    await waitFor(
      () => expect(mockRepo(repoId).branches.local.map(({ name }) => name)).toContain("bundle/main"),
      { timeout: 3000 },
    );
  });

  it("says what is missing for a partial one", async () => {
    await renderApp({ viewId: "bundles" });
    await userEvent.click(await screen.findByRole("tab", { name: "Read" }));
    await userEvent.type(screen.getByLabelText(/^File/), "/home/robin/partial.bundle");
    await userEvent.click(screen.getByRole("button", { name: "Read it" }));
    expect(await screen.findByText("The bundle cannot be used here.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Bring them here" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Clone in a new folder" })).toBeDisabled();
  });
});
